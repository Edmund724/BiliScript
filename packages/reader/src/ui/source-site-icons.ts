import { DOMAIN_ICON_RULES, SOURCE_SITE_EVEN_ODD_SITES, SOURCE_SITE_ICON_PATHS } from "./source-site-icons.generated.js";

export { DOMAIN_ICON_RULES, SOURCE_SITE_ICON_PATHS };
export type SourceSiteIconId = keyof typeof SOURCE_SITE_ICON_PATHS;
export type SourceSiteTone = "0" | "1" | "2";

export type ResolvedSourceSiteBadge =
  | {
      kind: "icon";
      site: SourceSiteIconId;
      host: string;
      svg: string;
    }
  | {
      kind: "monogram";
      host: string;
      letter: string;
      tone: SourceSiteTone;
    };

export function normalizeExternalSourceHost(url: string): string {
  const trimmed = String(url || "").trim();
  if (!trimmed) {
    return "";
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "";
    }
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
    return host;
  } catch {
    return "";
  }
}

export function matchSourceSiteIcon(host: string): SourceSiteIconId | null {
  const normalized = host.toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
  if (!normalized) {
    return null;
  }
  for (const [domain, site] of DOMAIN_ICON_RULES) {
    if (normalized === domain || normalized.endsWith(`.${domain}`)) {
      return site;
    }
  }
  return null;
}

export function hashSourceHostTone(host: string): SourceSiteTone {
  const normalized = host.toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const bucket = (hash >>> 0) % 3;
  if (bucket === 0) {
    return "0";
  }
  if (bucket === 1) {
    return "1";
  }
  return "2";
}

export function resolveSourceSiteMonogramLetter(host: string): string {
  const normalized = host.toLowerCase().replace(/\.+$/, "").replace(/^www\./, "");
  const matched = normalized.match(/[a-z0-9]/i);
  if (matched && matched[0]) {
    return matched[0].toUpperCase();
  }
  return "?";
}

export function renderSourceSiteIcon(site: SourceSiteIconId): string {
  const fillRule = SOURCE_SITE_EVEN_ODD_SITES.has(site) ? ' fill-rule="evenodd"' : "";
  return `<svg viewBox="0 0 24 24" fill="currentColor" focusable="false" aria-hidden="true"><path${fillRule} d="${SOURCE_SITE_ICON_PATHS[site]}"></path></svg>`;
}

export function resolveSourceSiteBadge(url: string): ResolvedSourceSiteBadge | null {
  const host = normalizeExternalSourceHost(url);
  if (!host) {
    return null;
  }
  const site = matchSourceSiteIcon(host);
  if (site) {
    return {
      kind: "icon",
      site,
      host,
      svg: renderSourceSiteIcon(site)
    };
  }
  return {
    kind: "monogram",
    host,
    letter: resolveSourceSiteMonogramLetter(host),
    tone: hashSourceHostTone(host)
  };
}
