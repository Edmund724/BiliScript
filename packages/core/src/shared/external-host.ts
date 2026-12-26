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

function parseIpv4ToInt(raw: string): number | null {
  const parts = raw.split(".");
  if (parts.length !== 4) {
    return null;
  }
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) {
      return null;
    }
    value = ((value << 8) | num) >>> 0;
  }
  return value >>> 0;
}

function isBlockedIpv4Int(num: number): boolean {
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

function parseIpv6Groups(rawIp: string): number[] | null {
  const withoutZone = rawIp.split("%")[0]?.toLowerCase() ?? "";
  if (!withoutZone || !withoutZone.includes(":")) {
    return null;
  }
  const hasDoubleColon = withoutZone.includes("::");
  if (hasDoubleColon && withoutZone.indexOf("::") !== withoutZone.lastIndexOf("::")) {
    return null;
  }
  const expandSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i] ?? "";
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
  const parts = withoutZone.split("::");
  const left = expandSide(parts[0] ?? "");
  const right = expandSide(parts[1] ?? "");
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isBlockedIpv6Groups(g: readonly number[]): boolean {
  const g0 = g[0] ?? 0;
  const g1 = g[1] ?? 0;
  const g2 = g[2] ?? 0;
  const g3 = g[3] ?? 0;
  const g4 = g[4] ?? 0;
  const g5 = g[5] ?? 0;
  const g6 = g[6] ?? 0;
  const g7 = g[7] ?? 0;
  const isAllZeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (isAllZeroPrefix && g5 === 0) return true;
  if (isAllZeroPrefix && g5 === 0xffff) {
    return isBlockedIpv4Int(((g6 << 16) | g7) >>> 0);
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) return true;
  if (g0 === 0x0064 && g1 === 0xff9b) return true;
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  if (g0 === 0x2001 && g1 === 0x0db8) return true;
  if (g0 === 0x2002) {
    return isBlockedIpv4Int(((g1 << 16) | g2) >>> 0);
  }
  if ((g0 & 0xfe00) === 0xfc00) return true;
  if ((g0 & 0xffc0) === 0xfe80) return true;
  if ((g0 & 0xffc0) === 0xfec0) return true;
  if ((g0 & 0xff00) === 0xff00) return true;
  return false;
}

export function isBlockedExternalHostname(rawHost: string): boolean {
  const host = String(rawHost || "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (!host) {
    return true;
  }
  if (BLOCKED_HOSTNAMES.has(host)) {
    return true;
  }
  if (BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }
  const ipv4 = parseIpv4ToInt(host);
  if (ipv4 !== null) {
    return isBlockedIpv4Int(ipv4);
  }
  if (host.includes(":")) {
    const groups = parseIpv6Groups(host);
    return groups ? isBlockedIpv6Groups(groups) : true;
  }
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return true;
  }
  return false;
}

const SENSITIVE_ROUTE = /(?:^|[./_#?&=-])(?:log[-_]?in|log[-_]?out|sign[-_]?(?:in|out|up)|sso|passport|oauth2?|auth(?:enticate|orize)?|password|checkout|cashier|billing|payments?|pay|wallet|captcha|recaptcha|登录|支付|收银台|验证码)(?:$|[./_#?&=-])/i;

const ACCOUNT_ACTION = /(?:^|[./#?&=_-])(?:delete|remove|unsubscribe|subscribe|follow|unfollow|vote|like|buy|purchase|refund|submit|send|download)(?:$|[./#?&=_-])/i;
const RESTRICTED_FORM_ACTION = /(?:^|[./#?&=_-])(?:buy|purchase|refund|download|security|passkey|2fa|mfa|recovery)(?:$|[./#?&=_-])/i;

export function isBrowsable(raw: string): boolean {
  return isWebTarget(raw, false);
}

export function isConfirmableFormTarget(raw: string): boolean {
  return isWebTarget(raw, true);
}

function isWebTarget(raw: string, form: boolean): boolean {
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return false;
    const host = url.hostname.replace(/\.$/, "");
    if (!/[.:]/.test(host) || isBlockedExternalHostname(host) || /\.(?:lan|home|corp)$/i.test(host)) return false;
    if (/^(?:chromewebstore\.google\.com|addons\.mozilla\.org)$/.test(host) ||
        (host === "chrome.google.com" && url.pathname.startsWith("/webstore")) ||
        (host === "microsoftedge.microsoft.com" && url.pathname.startsWith("/addons"))) return false;
    const path = decodeURIComponent(url.pathname);
    const route = path + "#" + decodeURIComponent(url.hash);
    const blocked = form ? RESTRICTED_FORM_ACTION : ACCOUNT_ACTION;
    if (/\.pdf$/i.test(path) || SENSITIVE_ROUTE.test(host + route) || blocked.test(route)) return false;
    for (const [key, value] of url.searchParams) {
      if (blocked.test(key) || (/^(action|op|do)$/i.test(key) && (blocked.test(value) || SENSITIVE_ROUTE.test(value)))) return false;
    }
    return true;
  } catch {
    return false;
  }
}
