import { isBridgePublicBiliUrl, publicDmUrl } from "@biliscript/core/bilibili/bridge-public";
import { proxyAgent, requestBili } from "./bili-network.mjs";
import { BRIDGE_ERROR_CODES } from "./error-envelope.mjs";
import { formatSubtitleClock } from "./formatting.mjs";
import { createAbortError } from "./shared.mjs";
import { isBiliArticleUrl, isBiliShortLink, parseBiliBridgeTarget } from "./target-input.mjs";
import { lookup as dnsLookupCallback } from "node:dns";
import { lookup as dnsLookupAsync } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { createBrotliDecompress, createGunzip, createInflate, createInflateRaw } from "node:zlib";

export const DEFAULT_WEB_FETCH_TIMEOUT_MS = 15000;
export const MAX_WEB_FETCH_TIMEOUT_MS = 30000;
export const DEFAULT_WEB_FETCH_MAX_CHARS = 32000;
export const MAX_WEB_FETCH_CHARS = 32000;
const MAX_WEB_FETCH_RAW_BYTES = 2 * 1024 * 1024;
const MAX_WEB_FETCH_DECOMPRESSED_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const DANMAKU_TIMEOUT_MS = 1500;
const DANMAKU_HOST = "comment.bilibili.com";
const DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal"
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".arpa",
  ".home.arpa"
];

const ALLOWED_TEXT_CONTENT_TYPES = [
  "text/",
  "application/json",
  "application/ld+json",
  "application/xml",
  "application/xhtml+xml",
  "application/rss+xml",
  "application/atom+xml",
  "application/javascript",
  "application/x-javascript",
  "application/ecmascript",
  "application/yaml",
  "application/x-yaml",
  "application/toml"
];

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const BVID_RE = /^BV[0-9A-Za-z]{10}$/;

function parseIpv4ToInt(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    value = ((value << 8) | num) >>> 0;
  }
  return value >>> 0;
}

function isBlockedIpv4Int(num) {
  const a = (num >>> 24) & 0xff;
  const b = (num >>> 16) & 0xff;
  const c = (num >>> 8) & 0xff;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

function parseIpv6Groups(rawIp) {
  const withoutZone = rawIp.split("%")[0].toLowerCase();
  const hasDoubleColon = withoutZone.includes("::");
  if (hasDoubleColon && withoutZone.indexOf("::") !== withoutZone.lastIndexOf("::")) {
    return null;
  }
  const expandSide = (side) => {
    if (!side) return [];
    const tokens = side.split(":");
    const groups = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const ipv4 = parseIpv4ToInt(token);
        if (ipv4 === null) return null;
        groups.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        groups.push(parseInt(token, 16));
      }
    }
    return groups;
  };
  if (!hasDoubleColon) {
    const groups = expandSide(withoutZone);
    return groups && groups.length === 8 ? groups : null;
  }
  const [leftRaw, rightRaw] = withoutZone.split("::");
  const left = expandSide(leftRaw);
  const right = expandSide(rightRaw);
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

export function isBlockedIpAddress(rawIp) {
  const cleaned = String(rawIp || "").trim().replace(/^\[|\]$/g, "");
  const version = net.isIP(cleaned);
  if (version === 4) {
    const num = parseIpv4ToInt(cleaned);
    return num === null ? true : isBlockedIpv4Int(num);
  }
  if (version === 6) {
    const g = parseIpv6Groups(cleaned);
    if (!g) return true;
    const isAllZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;
    if (isAllZeroPrefix && g[5] === 0) return true;
    if (isAllZeroPrefix && g[5] === 0xffff) {
      const embeddedIpv4 = (((g[6] << 16) | g[7]) >>> 0);
      return isBlockedIpv4Int(embeddedIpv4);
    }
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) return true;
    if (g[0] === 0x0064 && g[1] === 0xff9b) return true;
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
    if (g[0] === 0x2002) {
      const embeddedIpv4 = (((g[1] << 16) | g[2]) >>> 0);
      return isBlockedIpv4Int(embeddedIpv4);
    }
    if ((g[0] & 0xfe00) === 0xfc00) return true;
    if ((g[0] & 0xffc0) === 0xfe80) return true;
    if ((g[0] & 0xffc0) === 0xfec0) return true;
    if ((g[0] & 0xff00) === 0xff00) return true;
    return false;
  }
  return true;
}

export function isBlockedHostname(rawHost) {
  const host = String(rawHost || "").trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (net.isIP(host)) return isBlockedIpAddress(host);
  return false;
}

export async function validateAndResolvePublicUrl(rawUrl, { dnsLookup = dnsLookupAsync, allowedHosts = null } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("URL 格式无效");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`仅允许抓取公网 http/https 链接，已拒绝协议: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("不允许抓取包含内嵌凭据的 URL");
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!hostname) {
    throw new Error("URL 缺少主机名");
  }
  if (allowedHosts && !allowedHosts(hostname)) {
    throw new Error(`目标域名不在允许列表中: ${hostname}`);
  }
  if (isBlockedHostname(hostname)) {
    throw new Error(`安全策略拦截：禁止抓取环回、私网或保留地址（${hostname}）`);
  }
  const ipVersion = net.isIP(hostname);
  if (ipVersion) {
    return {
      parsed,
      hostname,
      address: hostname,
      family: ipVersion
    };
  }
  let records;
  try {
    records = await dnsLookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error(`域名解析失败: ${hostname}`);
  }
  const list = Array.isArray(records) ? records : records ? [records] : [];
  if (list.length === 0) {
    throw new Error(`域名未解析到有效地址: ${hostname}`);
  }
  for (const record of list) {
    if (!record?.address || isBlockedIpAddress(record.address)) {
      throw new Error(`安全策略拦截：域名 ${hostname} 解析到了私网、环回或云元数据地址`);
    }
  }
  const selected = list[0];
  return {
    parsed,
    hostname,
    address: selected.address,
    family: selected.family || net.isIP(selected.address)
  };
}

function isAllowedTextContentType(contentType) {
  const normalized = String(contentType || "").split(";")[0].trim().toLowerCase();
  if (!normalized) return true;
  return ALLOWED_TEXT_CONTENT_TYPES.some((prefix) =>
    prefix.endsWith("/") ? normalized.startsWith(prefix) : normalized === prefix
  );
}

function createPinnedLookup(pinnedAddress, pinnedFamily) {
  return (hostname, options, callback) => {
    const cb = typeof options === "function" ? options : callback;
    const opts = typeof options === "object" && options !== null ? options : {};
    if (opts.all) {
      cb(null, [{ address: pinnedAddress, family: pinnedFamily }]);
      return;
    }
    cb(null, pinnedAddress, pinnedFamily);
  };
}

export function defaultRawHttpRequest(resolved, { direct, proxy, proxyAuth, headers, timeoutMs, maxRawBytes, maxDecompressedBytes, signal, requireTextContentType }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError(signal));
      return;
    }
    const client = resolved.parsed.protocol === "https:" ? https : http;
    let settled = false;
    let req = null;
    let activeStream = null;
    const tunnel = proxy ? new AbortController() : null;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      if (error) {
        tunnel?.abort();
        try {
          activeStream?.destroy();
        } catch {
        }
        try {
          req?.destroy();
        } catch {
        }
        reject(error);
      } else {
        resolve(result);
      }
    };
    const onAbort = () => {
      finish(createAbortError(signal));
    };
    const timer = setTimeout(() => {
      finish(Object.assign(new Error(`抓取请求超时（${timeoutMs}ms）`), { code: "ETIMEDOUT" }));
    }, timeoutMs);
    timer.unref?.();
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const requestOptions = {
      ...(direct ? { agent: new client.Agent() } : {}),
      ...(proxy ? { agent: proxyAgent(resolved, proxy, proxyAuth, tunnel.signal) } : {}),
      protocol: resolved.parsed.protocol,
      hostname: resolved.hostname,
      port: resolved.parsed.port || undefined,
      path: `${resolved.parsed.pathname}${resolved.parsed.search}`,
      method: "GET",
      headers: {
        "user-agent": DEFAULT_USER_AGENT,
        "accept-encoding": "gzip, deflate, br",
        ...headers
      },
      lookup: resolved.address ? createPinnedLookup(resolved.address, resolved.family) : dnsLookupCallback,
      ...(resolved.parsed.protocol === "https:" ? { servername: resolved.hostname } : {})
    };

    req = client.request(requestOptions, (res) => {
      const status = res.statusCode || 0;
      const responseHeaders = res.headers || {};
      if (status >= 300 && status < 400 && responseHeaders.location) {
        res.resume();
        finish(null, {
          status,
          headers: responseHeaders,
          body: "",
          redirectLocation: String(responseHeaders.location)
        });
        return;
      }

      const contentType = String(responseHeaders["content-type"] || "");
      if (requireTextContentType && !isAllowedTextContentType(contentType)) {
        res.destroy();
        finish(new Error(`不支持抓取非文本类型内容: ${contentType.split(";")[0].trim()}`));
        return;
      }

      const contentLength = Number(responseHeaders["content-length"]);
      if (Number.isFinite(contentLength) && contentLength > maxRawBytes) {
        res.destroy();
        finish(new Error(`响应体超过最大允许大小（${maxRawBytes} 字节）`));
        return;
      }

      let rawBytes = 0;
      let decompressedBytes = 0;
      const chunks = [];
      const encoding = String(responseHeaders["content-encoding"] || "").trim().toLowerCase();
      let decoder = null;
      if (encoding === "gzip" || encoding === "x-gzip") {
        decoder = createGunzip();
      } else if (encoding === "deflate") {
        decoder = resolved.hostname === DANMAKU_HOST && /^\/\d+\.xml$/.test(resolved.parsed.pathname)
          ? createInflateRaw()
          : createInflate();
      } else if (encoding === "br") {
        decoder = createBrotliDecompress();
      }

      res.on("data", (chunk) => {
        rawBytes += chunk.length;
        if (rawBytes > maxRawBytes) {
          finish(new Error(`响应体超过最大允许大小（${maxRawBytes} 字节）`));
          return;
        }
        if (decoder) {
          decoder.write(chunk);
        } else {
          decompressedBytes += chunk.length;
          if (decompressedBytes > maxDecompressedBytes) {
            finish(new Error("解压后响应体超过最大允许大小"));
            return;
          }
          chunks.push(chunk);
        }
      });

      res.on("error", (error) => finish(error));

      if (decoder) {
        activeStream = decoder;
        decoder.on("data", (chunk) => {
          decompressedBytes += chunk.length;
          if (decompressedBytes > maxDecompressedBytes) {
            finish(new Error("解压后响应体超过最大允许大小"));
            return;
          }
          chunks.push(chunk);
        });
        decoder.on("error", (error) => finish(error));
        decoder.on("end", () => {
          finish(null, {
            status,
            headers: responseHeaders,
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
        res.on("end", () => decoder.end());
      } else {
        activeStream = res;
        res.on("end", () => {
          finish(null, {
            status,
            headers: responseHeaders,
            body: Buffer.concat(chunks).toString("utf8")
          });
        });
      }
    });

    req.on("error", (error) => finish(error));
    req.end();
  });
}

async function fetchPublicTextWithRedirects(
  rawUrl,
  {
    headers = {},
    timeoutMs = DEFAULT_WEB_FETCH_TIMEOUT_MS,
    maxRawBytes = MAX_WEB_FETCH_RAW_BYTES,
    maxDecompressedBytes = MAX_WEB_FETCH_DECOMPRESSED_BYTES,
    signal,
    dnsLookup = dnsLookupAsync,
    rawRequest = defaultRawHttpRequest,
    allowedHosts = null,
    allowUrl,
    requireTextContentType = true
  } = {}
) {
  let currentUrl = String(rawUrl || "").trim();
  const startedAt = Date.now();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (signal?.aborted) throw createAbortError(signal);
    const remainingMs = Math.max(100, timeoutMs - (Date.now() - startedAt));
    if (allowUrl && !allowUrl(currentUrl)) throw new Error("不支持的 B 站公开读取地址");
    const resolved = await validateAndResolvePublicUrl(currentUrl, { dnsLookup, allowedHosts });
    if (signal?.aborted) throw createAbortError(signal);
    const requestOptions = {
      headers,
      timeoutMs: remainingMs,
      maxRawBytes,
      maxDecompressedBytes,
      signal,
      requireTextContentType
    };
    const response = isBilibiliPublicHost(resolved.hostname) || resolved.hostname === "b23.tv"
      ? await requestBili(resolved, requestOptions, rawRequest)
      : await rawRequest(resolved, requestOptions);
    if (response.redirectLocation) {
      if (hop >= MAX_REDIRECTS) {
        throw new Error(`重定向次数超过上限（最多 ${MAX_REDIRECTS} 次）`);
      }
      currentUrl = new URL(response.redirectLocation, resolved.parsed.toString()).toString();
      continue;
    }
    return {
      finalUrl: resolved.parsed.toString(),
      status: response.status,
      headers: response.headers || {},
      body: response.body || ""
    };
  }
  throw new Error(`重定向次数超过上限（最多 ${MAX_REDIRECTS} 次）`);
}

const NAMED_HTML_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™"
};

export function decodeHtmlEntities(input) {
  return String(input || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, entity) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith("#x")) {
      const code = parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (lower.startsWith("#")) {
      const code = parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, lower)
      ? NAMED_HTML_ENTITIES[lower]
      : full;
  });
}

function stripTagsToText(html) {
  const withBreaks = html
    .replace(/<(?:br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|section|article|main|h[1-6]|li|tr|blockquote|pre|dt|dd|figcaption)>/gi, "\n")
    .replace(/<(?:td|th)\b[^>]*>/gi, "\t")
    .replace(/<[^>]+>/g, " ");
  const decoded = decodeHtmlEntities(withBreaks);
  return decoded
    .replace(/\r\n/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractReadableHtml(html) {
  const source = String(html || "");
  const titleMatch = source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim() : "";

  const sanitized = source
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|iframe|canvas)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");

  const articleMatch = sanitized.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = sanitized.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const bodyMatch = sanitized.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);

  const candidates = [articleMatch?.[1], mainMatch?.[1], bodyMatch?.[1], sanitized].filter(Boolean);
  let chosen = candidates[candidates.length - 1] || "";
  for (const candidate of candidates) {
    const plain = stripTagsToText(candidate);
    if (plain.length >= 200) {
      chosen = candidate;
      break;
    }
  }

  const withoutChrome = chosen.replace(/<(nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const cleanedText = stripTagsToText(withoutChrome);
  const fallbackText = stripTagsToText(chosen);
  const text = cleanedText.length >= 100 ? cleanedText : fallbackText;
  return { title, text };
}

function clampFetchTimeoutMs(raw) {
  if (raw === undefined || raw === null) return DEFAULT_WEB_FETCH_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 500) return DEFAULT_WEB_FETCH_TIMEOUT_MS;
  return Math.min(MAX_WEB_FETCH_TIMEOUT_MS, Math.floor(value));
}

function clampMaxChars(raw) {
  if (raw === undefined || raw === null) return DEFAULT_WEB_FETCH_MAX_CHARS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 1) return DEFAULT_WEB_FETCH_MAX_CHARS;
  return Math.min(MAX_WEB_FETCH_CHARS, Math.floor(value));
}

export async function fetchExternalWebPage(
  options = {},
  { signal, dnsLookup = dnsLookupAsync, rawRequest = defaultRawHttpRequest } = {}
) {
  const requestedUrl = String(options.url || "").trim();
  if (!requestedUrl) {
    throw new Error("请提供要抓取的网页 URL");
  }
  const timeoutMs = clampFetchTimeoutMs(options.timeoutMs);
  const maxChars = clampMaxChars(options.maxChars);
  const offset = Number.isInteger(Number(options.offset)) && Number(options.offset) > 0
    ? Number(options.offset)
    : 0;

  const response = await fetchPublicTextWithRedirects(requestedUrl, {
    headers: {
      accept: "text/html,application/xhtml+xml,text/plain,text/markdown,application/json;q=0.9,*/*;q=0.5"
    },
    timeoutMs,
    signal,
    dnsLookup,
    rawRequest,
    requireTextContentType: true
  });

  if (response.status < 200 || response.status >= 300) {
    throw new Error(`抓取外部网页失败（HTTP ${response.status}）`);
  }

  const contentType = String(response.headers["content-type"] || "text/plain");
  const lowerType = contentType.split(";")[0].trim().toLowerCase();
  let title = "";
  let fullText = "";
  if (lowerType === "text/html" || lowerType === "application/xhtml+xml" || (!lowerType && /<html\b|<body\b/i.test(response.body))) {
    const extracted = extractReadableHtml(response.body);
    title = extracted.title;
    fullText = extracted.text;
  } else {
    fullText = response.body.replace(/\r\n/g, "\n").trim();
  }

  const totalChars = fullText.length;
  const sliced = offset < totalChars ? fullText.slice(offset, offset + maxChars) : "";
  const truncated = offset + sliced.length < totalChars;
  return {
    url: response.finalUrl,
    requestedUrl,
    status: response.status,
    contentType: lowerType || "text/plain",
    title,
    text: sliced,
    totalChars,
    offset,
    returnedChars: sliced.length,
    truncated,
    nextOffset: truncated ? offset + sliced.length : null
  };
}

function extractYoutubeVideoId(input) {
  const raw = String(input || "").trim();
  if (!raw) return "";
  if (YOUTUBE_ID_RE.test(raw)) return raw;
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.toLowerCase();
    if (host === "youtu.be") {
      const id = parsed.pathname.replace(/^\/+/, "").split("/")[0] || "";
      if (YOUTUBE_ID_RE.test(id)) return id;
    }
    if (host === "youtube.com" || host.endsWith(".youtube.com")) {
      const cleanPath = parsed.pathname.replace(/\/+$/, "");
      if (cleanPath === "/watch") {
        const v = String(parsed.searchParams.get("v") || "").trim();
        if (YOUTUBE_ID_RE.test(v)) return v;
      }
      const shortsMatch = cleanPath.match(/^\/(?:shorts|embed|live)\/([A-Za-z0-9_-]{11})/);
      if (shortsMatch?.[1]) return shortsMatch[1];
    }
  } catch {
  }
  return "";
}

function createAuthRequiredError(message, extra = {}) {
  return Object.assign(new Error(message), {
    error_code: BRIDGE_ERROR_CODES.AUTH_REQUIRED,
    retryable: false,
    requiresExtension: true,
    ...extra
  });
}

function publicTargetMismatch() {
  return Object.assign(new Error("公开视频与请求的编号或分 P 不一致，请核对视频链接。"), {
    error_code: BRIDGE_ERROR_CODES.INVALID_URL, retryable: false
  });
}

function parsePageIndexFromUrl(raw) {
  let pageIndex = 1;
  try {
    const parsed = new URL(raw);
    const p = Number(parsed.searchParams.get("p"));
    if (Number.isInteger(p) && p > 0) pageIndex = p;
  } catch {
  }
  return pageIndex;
}

function extractBiliTarget(input, requireExactTarget) {
  const raw = String(input || "").trim();
  if (!raw) return null;
  if (BVID_RE.test(raw)) {
    return { bvid: raw, pageIndex: 1 };
  }
  const pageIndex = parsePageIndexFromUrl(raw);
  const parsedBili = parseBiliBridgeTarget(raw);
  if (parsedBili.ok) {
    if (parsedBili.kind === "ugc") {
      return { bvid: parsedBili.bvid, pageIndex };
    }
    if (parsedBili.kind === "ugc-av") {
      return { aid: parsedBili.aid, pageIndex };
    }
    if (parsedBili.kind === "bangumi" || parsedBili.kind === "cheese") {
      throw createAuthRequiredError("番剧或课堂视频需要已登录扩展访问，当前扩展离线无法获取。", {
        reason: "bili-auth-video"
      });
    }
  }
  if (requireExactTarget) return null;
  const match = raw.match(/(BV[0-9A-Za-z]{10})/);
  if (!match?.[1]) return null;
  return { bvid: match[1], pageIndex };
}

function extractJsonObjectAfterMarker(source, marker) {
  const idx = source.indexOf(marker);
  if (idx < 0) return null;
  const start = source.indexOf("{", idx + marker.length);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(source.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function parseDescriptionChapters(description, duration) {
  const lines = String(description || "").split(/\r?\n/);
  const points = [];
  for (const line of lines) {
    const match = line.trim().match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s+[-–—:]?\s*(.+)$/);
    if (!match) continue;
    const hours = match[1] ? Number(match[1]) : 0;
    const mins = Number(match[2]);
    const secs = Number(match[3]);
    if (mins >= 60 || secs >= 60) continue;
    const from = hours * 3600 + mins * 60 + secs;
    const title = match[4].trim();
    if (!title) continue;
    if (points.length === 0 || from >= points[points.length - 1].from) {
      points.push({ from, title });
    }
  }
  if (points.length < 2) return [];
  return points.map((point, index) => {
    const nextFrom = index + 1 < points.length ? points[index + 1].from : Math.max(duration || 0, point.from);
    return {
      title: point.title,
      from: point.from,
      to: Math.max(point.from, nextFrom),
      source: "description"
    };
  });
}

function parseYoutubeJson3Subtitle(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return [];
  }
  const events = Array.isArray(parsed?.events) ? parsed.events : [];
  const items = [];
  for (const event of events) {
    if (!Array.isArray(event?.segs)) continue;
    const content = event.segs
      .map((seg) => (typeof seg?.utf8 === "string" ? seg.utf8 : ""))
      .join("")
      .replace(/\r?\n/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!content) continue;
    const startMs = Number(event.tStartMs);
    const durMs = Number(event.dDurationMs);
    const from = Number.isFinite(startMs) && startMs >= 0 ? Math.round(startMs) / 1000 : 0;
    const to = Number.isFinite(durMs) && durMs > 0 ? Math.round(startMs + durMs) / 1000 : from + 2;
    items.push({ from, to, content });
  }
  return items;
}

function parseYoutubeXmlSubtitle(rawText) {
  const items = [];
  const tagRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let match = tagRe.exec(rawText);
  while (match) {
    const attrs = match[1] || "";
    const startMatch = attrs.match(/\bstart="([^"]+)"/i);
    const durMatch = attrs.match(/\bdur="([^"]+)"/i);
    const from = Number(startMatch?.[1]);
    const dur = Number(durMatch?.[1]);
    const content = decodeHtmlEntities(match[2] || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\r?\n/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (content && Number.isFinite(from) && from >= 0) {
      const to = Number.isFinite(dur) && dur > 0 ? Math.round((from + dur) * 1000) / 1000 : from + 2;
      items.push({ from: Math.round(from * 1000) / 1000, to, content });
    }
    match = tagRe.exec(rawText);
  }
  return items;
}

function selectPreferredYoutubeTrack(tracks, preferredLanguage) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  const preferred = String(preferredLanguage || "").trim().toLowerCase();
  const scoreTrack = (track) => {
    const lang = String(track.languageCode || "").trim().toLowerCase();
    const isAuto = String(track.kind || "").trim().toLowerCase() === "asr";
    let score = isAuto ? 0 : 100;
    if (preferred) {
      if (lang === preferred) score += 50;
      else if (lang.startsWith(`${preferred}-`) || preferred.startsWith(`${lang}-`)) score += 30;
    } else {
      if (lang === "zh-hans" || lang === "zh-cn" || lang === "zh") score += 25;
      else if (lang.startsWith("zh")) score += 20;
      else if (lang === "en" || lang.startsWith("en-")) score += 15;
    }
    return score;
  };
  return tracks.slice().sort((a, b) => scoreTrack(b) - scoreTrack(a))[0];
}

function isYoutubeHost(hostname) {
  return hostname === "youtube.com" || hostname.endsWith(".youtube.com") || hostname === "youtu.be";
}

function isBilibiliPublicHost(hostname) {
  return (
    hostname === "bilibili.com" ||
    hostname.endsWith(".bilibili.com") ||
    hostname.endsWith(".hdslb.com")
  );
}

function formatUploadDateFromEpoch(epochSec) {
  const num = Number(epochSec);
  if (!Number.isFinite(num) || num <= 0) return "";
  return new Date(num * 1000).toISOString().slice(0, 10);
}

async function fetchYoutubePublicSubtitles(
  videoId,
  { language = "", timeoutMs, signal, dnsLookup, rawRequest, requireExactTarget }
) {
  const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&hl=en`;
  const page = await fetchPublicTextWithRedirects(watchUrl, {
    headers: {
      accept: "text/html,application/xhtml+xml",
      "accept-language": language ? `${language},en;q=0.8` : "zh-CN,zh;q=0.9,en;q=0.8",
      cookie: "CONSENT=YES+cb.20210328-17-p0.en+FX+667"
    },
    timeoutMs,
    signal,
    dnsLookup,
    rawRequest,
    allowedHosts: isYoutubeHost,
    requireTextContentType: true
  });
  if (page.status < 200 || page.status >= 300) {
    throw new Error(`拉取 YouTube 视频页失败（HTTP ${page.status}）`);
  }

  const playerResponse =
    extractJsonObjectAfterMarker(page.body, "var ytInitialPlayerResponse =") ||
    extractJsonObjectAfterMarker(page.body, "ytInitialPlayerResponse =");
  if (!playerResponse || typeof playerResponse !== "object") {
    throw new Error("未能从 YouTube 页面提取公开视频元数据，可能受风控限制");
  }
  const playabilityStatus = String(playerResponse.playabilityStatus?.status || "").toUpperCase();
  if (playabilityStatus === "LOGIN_REQUIRED") {
    throw createAuthRequiredError(
      String(playerResponse.playabilityStatus?.reason || "该 YouTube 视频需要登录才能访问，当前扩展离线无法获取。"),
      { code: -101, reason: "youtube-login-required" }
    );
  }

  const details = playerResponse.videoDetails || {};
  if (requireExactTarget && details.videoId !== videoId) throw publicTargetMismatch();
  const microformat = playerResponse.microformat?.playerMicroformatRenderer || {};
  const duration = Number(details.lengthSeconds) || 0;
  const description = String(details.shortDescription || "");
  const video = {
    site: "youtube",
    bvid: videoId,
    aid: "",
    cid: `yt:${videoId}`,
    title: String(details.title || ""),
    author: String(details.author || ""),
    description,
    uploadDate: String(microformat.publishDate || microformat.uploadDate || ""),
    duration,
    page: 1,
    pageCount: 1,
    tags: [],
    tagsStatus: "unsupported"
  };

  const chapters = parseDescriptionChapters(description, duration);
  const rawTracks = Array.isArray(playerResponse.captions?.playerCaptionsTracklistRenderer?.captionTracks)
    ? playerResponse.captions.playerCaptionsTracklistRenderer.captionTracks
    : [];
  const availableTracks = rawTracks.map((track, index) => {
    const isAuto = String(track?.kind || "").trim().toLowerCase() === "asr";
    const lang = String(track?.languageCode || "").trim();
    const name = String(track?.name?.simpleText || track?.name?.runs?.map((r) => r?.text || "").join("") || lang);
    const vssId = String(track?.vssId || lang || index).replace(/[^A-Za-z0-9._-]+/g, "-");
    return {
      trackId: `${isAuto ? "yt-auto" : "yt-cc"}-${vssId}`,
      language: lang,
      name,
      isAuto,
      baseUrl: String(track?.baseUrl || "").trim()
    };
  });

  const chosen = selectPreferredYoutubeTrack(rawTracks, language);
  if (!chosen || !chosen.baseUrl) {
    return {
      site: "youtube",
      video,
      pages: [],
      chapters,
      subtitle: {
        source: "none",
        trackId: "",
        language: "",
        items: []
      },
      availableTracks: availableTracks.map(({ baseUrl: _drop, ...rest }) => rest),
      reason: "no-public-subtitles"
    };
  }

  const chosenIndex = rawTracks.indexOf(chosen);
  const chosenMeta = availableTracks[chosenIndex] || availableTracks[0];
  let trackUrl;
  try {
    const parsedTrack = new URL(chosen.baseUrl.startsWith("//") ? `https:${chosen.baseUrl}` : chosen.baseUrl);
    parsedTrack.searchParams.set("fmt", "json3");
    trackUrl = parsedTrack.toString();
  } catch {
    throw new Error("YouTube 字幕轨地址无效");
  }

  const subtitleRes = await fetchPublicTextWithRedirects(trackUrl, {
    headers: { accept: "application/json,text/xml,*/*;q=0.5" },
    timeoutMs,
    signal,
    dnsLookup,
    rawRequest,
    allowedHosts: isYoutubeHost,
    requireTextContentType: true
  });
  if (subtitleRes.status < 200 || subtitleRes.status >= 300) {
    return {
      site: "youtube",
      video,
      pages: [],
      chapters,
      subtitle: {
        source: "none",
        trackId: chosenMeta.trackId,
        language: chosenMeta.language,
        items: []
      },
      availableTracks: availableTracks.map(({ baseUrl: _drop, ...rest }) => rest),
      reason: `subtitle-fetch-http-${subtitleRes.status}`
    };
  }

  const trimmed = subtitleRes.body.trim();
  const items = trimmed.startsWith("{")
    ? parseYoutubeJson3Subtitle(trimmed)
    : parseYoutubeXmlSubtitle(trimmed);
  return {
    site: "youtube",
    video,
    pages: [],
    chapters,
    subtitle: {
      source: items.length > 0 ? (chosenMeta.isAuto ? "youtube-auto" : "youtube-cc") : "none",
      trackId: chosenMeta.trackId,
      language: chosenMeta.language,
      items
    },
    availableTracks: availableTracks.map(({ baseUrl: _drop, ...rest }) => rest),
    ...(items.length === 0 ? { reason: "empty-subtitle-body" } : {})
  };
}

async function readBiliJson(url, { timeoutMs, signal, dnsLookup, rawRequest }, referer, allowUrl) {
  const response = await fetchPublicTextWithRedirects(url, {
    headers: { accept: "application/json", referer },
    timeoutMs,
    signal,
    dnsLookup,
    rawRequest,
    allowedHosts: isBilibiliPublicHost,
    allowUrl
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error("B 站公开接口请求失败（HTTP " + response.status + "）");
  }
  let payload;
  try {
    payload = JSON.parse(response.body);
  } catch {
    throw new Error("B 站公开接口响应不是有效 JSON");
  }
  if (Number(payload?.code) === -352 || Number(payload?.code) === -412) {
    throw new Error("B 站风控拦截（" + payload.code + "），请在浏览器中完成验证后再试。");
  }
  return payload;
}

function anonymousTracks(payload, aid, cid) {
  const tracks = payload?.data?.subtitle?.subtitles;
  if (payload?.code !== 0 || !Array.isArray(tracks)) return [];
  return tracks.flatMap(track => {
    const raw = String(track?.subtitle_url || "").replace(/^http:/, "https:");
    const parsed = URL.parse(raw, "https://www.bilibili.com/");
    if (!parsed || parsed.username || parsed.password) return [];
    const clean = parsed.origin + parsed.pathname;
    if (!isBridgePublicBiliUrl(clean) || parsed.hostname !== "aisubtitle.hdslb.com") return [];
    const ai = /\/prod\/(.+)$/i.exec(parsed.pathname)?.[1];
    if (ai && ai.length !== 32 && ai.slice(0, -32) !== aid + cid) return [];
    return [{ track, clean, signed: parsed.href }];
  });
}

export async function fetchBridgeBiliJson({ url, timeoutMs, trackPath }, deps) {
  const options = { ...deps, timeoutMs: clampFetchTimeoutMs(timeoutMs) };
  const referer = "https://www.bilibili.com/";
  const payload = await readBiliJson(url, options, referer, isBridgePublicBiliUrl);
  const target = new URL(url);
  if (target.pathname !== "/x/v2/dm/view" || payload?.code !== 0) return payload;
  const tracks = anonymousTracks(payload, target.searchParams.get("aid"), target.searchParams.get("oid"));
  if (trackPath !== undefined) {
    const selected = tracks.find(item => new URL(item.clean).pathname === trackPath);
    if (!selected) throw new Error("公开字幕列表已变化，请重新读取字幕。");
    return readBiliJson(selected.signed, options, referer, location => location === selected.signed);
  }
  if (payload.data?.subtitle) {
    payload.data.subtitle.subtitles = tracks.map(({ track, clean }) => ({ ...track, subtitle_url: clean }));
  }
  return payload;
}

export async function resolveBiliShareLink(input, { dnsLookup, rawRequest = defaultRawHttpRequest } = {}) {
  if (typeof input !== "string" || !/^https?:\/\/(?:b23\.tv|bili2233\.cn)\/[a-zA-Z0-9_-]+\/?(?:[?#].*)?$/i.test(input)) return input;
  const source = new URL(input);
  source.protocol = "https:";
  const resolved = await validateAndResolvePublicUrl(source.href, { dnsLookup });
  const { redirectLocation } = await requestBili(resolved, {
    timeoutMs: DEFAULT_WEB_FETCH_TIMEOUT_MS,
    maxRawBytes: MAX_WEB_FETCH_RAW_BYTES,
    maxDecompressedBytes: MAX_WEB_FETCH_DECOMPRESSED_BYTES,
    requireTextContentType: true
  }, rawRequest);
  const target = redirectLocation && URL.parse(redirectLocation, source);
  if (!target || target.username || target.password || target.port ||
    !/^https?:$/.test(target.protocol) || !/^(?:(?:www|m|t)\.)?bilibili\.com$/.test(target.hostname)) {
    throw new Error("无法展开 B 站短链，请提供完整的动态、专栏或视频链接。");
  }
  target.protocol = "https:";
  return target.href;
}

function sampleBiliDanmaku(xml, limit) {
  const entries = [];
  for (const [, attrs, body] of xml.matchAll(/<d\b([^<>]*)>([^<]*)<\/d>/g)) {
    const time = /\sp\s*=\s*["'](\d+(?:\.\d+)?)(?:,|["'])/.exec(attrs);
    if (!time) continue;
    const seconds = Number(time[1]);
    const content = decodeHtmlEntities(body).replace(/\s+/g, " ").trim();
    if (Number.isFinite(seconds) && content) entries.push({ seconds, content });
  }
  entries.sort((a, b) => a.seconds - b.seconds);
  const total = entries.length;
  const returned = Math.min(limit, total);
  if (!returned) return { total, returned };
  const withHours = entries[total - 1].seconds >= 3600;
  const lines = Array.from({ length: returned }, (_, i) => {
    const index = returned === 1 ? Math.floor(total / 2) : Math.round(i * (total - 1) / (returned - 1));
    const { seconds, content } = entries[index];
    return formatSubtitleClock(seconds, withHours) + " " + content;
  });
  return { total, returned, text: lines.join("\n") };
}

async function fetchPublicBiliDanmaku(cid, { signal, dnsLookup, rawRequest, danmakuLimit }, referer) {
  if (!Number.isSafeInteger(danmakuLimit) || danmakuLimit < 1 || !/^[1-9]\d*$/.test(cid)) return;
  const url = "https://" + DANMAKU_HOST + "/" + cid + ".xml";
  const controller = new AbortController();
  let timer;
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, DANMAKU_TIMEOUT_MS);
    timer.unref();
  });
  try {
    const request = fetchPublicTextWithRedirects(url, {
      headers: { accept: "application/xml, text/xml", referer },
      timeoutMs: DANMAKU_TIMEOUT_MS,
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      dnsLookup,
      rawRequest,
      allowUrl: location => location === url
    });
    const response = await Promise.race([request, deadline]);
    if (!response || response.status < 200 || response.status >= 300) return;
    return sampleBiliDanmaku(response.body, danmakuLimit);
  } catch {
    return;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBilibiliPublicSubtitles(target, options) {
  const pageIndex = target.pageIndex || 1;
  const viewQuery = target.bvid
    ? "bvid=" + encodeURIComponent(target.bvid)
    : "aid=" + encodeURIComponent(target.aid);
  const referer = target.bvid
    ? "https://www.bilibili.com/video/" + target.bvid
    : "https://www.bilibili.com/video/av" + target.aid;
  const viewJson = await readBiliJson(
    "https://api.bilibili.com/x/web-interface/view?" + viewQuery,
    options,
    referer
  );
  if (Number(viewJson?.code) === -101 || Number(viewJson?.code) === -403) {
    throw createAuthRequiredError(
      String(viewJson?.message || "该 B 站视频需要登录或权限才能访问，当前扩展离线无法获取。"),
      { code: Number(viewJson.code), reason: Number(viewJson.code) === -101 ? "bili-login-required" : "bili-vip-required" }
    );
  }
  if (viewJson?.code !== 0 || !viewJson?.data) {
    throw new Error(String(viewJson?.message || "B 站公开视频信息获取失败"));
  }
  const data = viewJson.data;
  if (typeof data.redirect_url === "string" && /\/(?:bangumi|cheese)\/play\//i.test(data.redirect_url)) {
    throw createAuthRequiredError("该视频已跳转至番剧或课堂页面，需要已登录扩展访问。", {
      reason: "bili-auth-video"
    });
  }
  const rawPages = Array.isArray(data.pages) ? data.pages : [];
  const pages = rawPages.map((p, idx) => ({
    cid: String(p?.cid || ""),
    page: Number(p?.page) || idx + 1,
    part: String(p?.part || ""),
    duration: Number(p?.duration) || 0
  }));
  const targetPage = pages.find((p) => p.page === pageIndex) || pages[0] || {
    cid: String(data.cid || ""),
    page: 1,
    part: "",
    duration: Number(data.duration) || 0
  };
  if (options.requireExactTarget && (
    (target.bvid && target.bvid !== data.bvid) || (target.aid && String(target.aid) !== String(data.aid)) ||
    targetPage.page !== pageIndex || !targetPage.cid
  )) throw publicTargetMismatch();
  const video = {
    site: "bilibili",
    bvid: String(data.bvid || target.bvid || ""),
    aid: String(data.aid || target.aid || ""),
    cid: targetPage.cid || String(data.cid || ""),
    title: String(data.title || ""),
    author: String(data.owner?.name || ""),
    description: String(data.desc || ""),
    uploadDate: formatUploadDateFromEpoch(data.pubdate),
    duration: targetPage.duration || Number(data.duration) || 0,
    page: targetPage.page,
    pageCount: pages.length || 1,
    tags: [],
    tagsStatus: "unavailable"
  };

  let rawSubtitles = [];
  let player = null;
  if (video.cid) {
    const playerQuery = video.bvid
      ? "bvid=" + encodeURIComponent(video.bvid)
      : "aid=" + encodeURIComponent(video.aid);
    const playerJson = await readBiliJson(
      "https://api.bilibili.com/x/player/v2?" + playerQuery + "&cid=" + encodeURIComponent(video.cid),
      options,
      referer
    );
    if (Number(playerJson?.code) === -101 || Number(playerJson?.code) === -403) {
      throw createAuthRequiredError(
        String(playerJson?.message || "该 B 站视频字幕需要登录或权限才能访问，当前扩展离线无法获取。"),
        { code: Number(playerJson.code), reason: Number(playerJson.code) === -101 ? "bili-login-required" : "bili-vip-required" }
      );
    }
    player = playerJson?.data;
    if (Array.isArray(player?.subtitle?.subtitles)) rawSubtitles = player.subtitle.subtitles;
    if (!rawSubtitles.length && playerJson?.code === 0 && (player?.need_login_subtitle || Number(player?.login_mid) === 0)
      && !data.is_upower_exclusive && !player?.is_upower_exclusive && /^\d+$/.test(video.aid) && /^\d+$/.test(video.cid)) {
      const dm = await readBiliJson(
        publicDmUrl(video.aid, video.cid),
        options,
        referer,
        isBridgePublicBiliUrl
      );
      rawSubtitles = anonymousTracks(dm, video.aid, video.cid).map(({ track, signed }) => ({ ...track, subtitle_url: signed }));
    }
  }
  if (!rawSubtitles.length && (data.is_upower_exclusive || player?.is_upower_exclusive)) {
    throw createAuthRequiredError("该视频为充电专属内容，当前扩展离线无法验证登录与充电权限。", {
      code: -403,
      reason: "upower-exclusive"
    });
  }
  if (!rawSubtitles.length && (data.rights?.pay === 1 || data.rights?.arc_pay === 1)) {
    throw createAuthRequiredError("该视频为付费内容，当前扩展离线无法验证购买权限。", {
      code: -403,
      reason: "bili-vip-required"
    });
  }

  const [track, danmaku] = await Promise.all([
    readBiliSubtitleTrack(rawSubtitles, options, referer),
    fetchPublicBiliDanmaku(video.cid, options, referer)
  ]);
  return { site: "bilibili", video, pages, chapters: [], ...track, ...(danmaku ? { danmaku } : {}) };
}

async function readBiliSubtitleTrack(rawSubtitles, options, referer) {
  const availableTracks = rawSubtitles.map((track, idx) => ({
    trackId: String(track?.id_str || track?.id || `bili-${idx}`),
    language: String(track?.lan || ""),
    name: String(track?.lan_doc || track?.lan || ""),
    isAuto: Boolean(track?.ai_type),
    subtitleUrl: String(track?.subtitle_url || "").trim()
  }));

  const preferred = options.language.toLowerCase();
  const chosen = availableTracks.find((t) => preferred && t.language.toLowerCase() === preferred && t.subtitleUrl)
    || availableTracks.find((t) => t.subtitleUrl)
    || null;

  if (!chosen) {
    return {
      subtitle: {
        source: "none",
        trackId: "",
        language: "",
        items: []
      },
      availableTracks: availableTracks.map(({ subtitleUrl: _drop, ...rest }) => rest),
      reason: "no-public-subtitles"
    };
  }

  const normalizedUrl = chosen.subtitleUrl.startsWith("//")
    ? `https:${chosen.subtitleUrl}`
    : chosen.subtitleUrl;
  const parsed = await readBiliJson(normalizedUrl, options, referer);
  const items = Array.isArray(parsed?.body)
    ? parsed.body
        .filter((entry) => typeof entry?.content === "string" && entry.content.trim())
        .map((entry) => ({
          from: Number(entry.from) || 0,
          to: Number(entry.to) || Number(entry.from) || 0,
          content: String(entry.content).trim()
        }))
    : [];
  return {
    subtitle: {
      source: items.length > 0 ? "bilibili-cc" : "none",
      trackId: chosen.trackId,
      language: chosen.language,
      items
    },
    availableTracks: availableTracks.map(({ subtitleUrl: _drop, ...rest }) => rest),
    ...(items.length === 0 ? { reason: "empty-subtitle-body" } : {})
  };
}

export async function fetchPublicVideoSubtitles(
  options = {},
  { signal, dnsLookup = dnsLookupAsync, rawRequest = defaultRawHttpRequest, danmakuLimit } = {}
) {
  let input = String(options.url || options.videoId || options.bvid || "").trim();
  if (!input) {
    throw new Error("请提供有效的视频链接、YouTube 视频 ID 或 B 站 BV 号");
  }
  const timeoutMs = clampFetchTimeoutMs(options.timeoutMs);
  const language = typeof options.language === "string" ? options.language.trim() : "";

  if (isBiliShortLink(input)) {
    input = await resolveBiliShareLink(input, { dnsLookup, rawRequest });
    if (isBiliArticleUrl(input)) {
      throw createAuthRequiredError("该短链指向 B 站动态、Opus 或专栏，当前扩展离线无法获取。", {
        reason: "bili-article"
      });
    }
  }

  const fetchOptions = { language, timeoutMs, signal, dnsLookup, rawRequest, requireExactTarget: options.requireExactTarget };
  const bili = extractBiliTarget(input, options.requireExactTarget);
  if (bili) {
    return fetchBilibiliPublicSubtitles(bili, { ...fetchOptions, danmakuLimit });
  }
  const ytId = extractYoutubeVideoId(input);
  if (ytId) {
    return fetchYoutubePublicSubtitles(ytId, fetchOptions);
  }
  throw new Error("请提供有效的 YouTube 或 B 站公开视频链接 / ID");
}
