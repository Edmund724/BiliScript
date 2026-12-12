const UPOS_HOST_RE = /^upos-/i;
const BILI_CDN_HOST_RE = /(?:^|\.)(?:bilivideo\.com|bilivideo\.cn|akamaized\.net)$/i;
const MCDN_HOST_RE = /(?:^|\.)mcdn\.bilivideo\.cn$/i;
const PCDN_HOST_RE = /(?:^|\.)(?:szbdyd\.com|biliapi\.net)$/i;
const REGIONAL_EDGE_HOST_RE = /^cn-[a-z0-9-]+-\d+-\d+\.bilivideo\.(?:com|cn)$/i;

export interface PrioritizeBiliMediaUrlsOptions {
  readonly excludeP2p?: boolean;
  readonly fallbackToP2pIfEmpty?: boolean;
}

export interface DashAudioTrackLike {
  readonly baseUrl?: string | null;
  readonly base_url?: string | null;
  readonly backupUrl?: ReadonlyArray<string | null | undefined> | null;
  readonly backup_url?: ReadonlyArray<string | null | undefined> | null;
}

export function extractMediaHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function isBiliMcdnHost(host: string): boolean {
  return MCDN_HOST_RE.test(host.trim().toLowerCase());
}

export function isBiliPcdnHost(host: string): boolean {
  return PCDN_HOST_RE.test(host.trim().toLowerCase());
}

export function isBiliP2pMediaHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return Boolean(normalized) && (MCDN_HOST_RE.test(normalized) || PCDN_HOST_RE.test(normalized));
}

export function isBiliP2pMediaUrl(rawUrl: string): boolean {
  return isBiliP2pMediaHost(extractMediaHost(rawUrl));
}

export function classifyBiliMediaUrlPriority(rawUrl: string): number {
  const host = extractMediaHost(rawUrl);
  if (!host) {
    return 5;
  }
  if (isBiliP2pMediaHost(host)) {
    return 4;
  }
  if (BILI_CDN_HOST_RE.test(host)) {
    if (UPOS_HOST_RE.test(host)) {
      return 0;
    }
    if (REGIONAL_EDGE_HOST_RE.test(host)) {
      return 2;
    }
    return 1;
  }
  return 3;
}

export function prioritizeBiliMediaUrls(
  urls: Iterable<string | null | undefined>,
  options: PrioritizeBiliMediaUrlsOptions = {}
): string[] {
  const excludeP2p = options.excludeP2p === true;
  const fallbackToP2pIfEmpty = options.fallbackToP2pIfEmpty === true;
  const seen = new Set<string>();
  const primary: Array<{ url: string; priority: number; index: number }> = [];
  const excludedP2p: Array<{ url: string; priority: number; index: number }> = [];
  let index = 0;

  for (const raw of urls) {
    const url = typeof raw === "string" ? raw.trim() : "";
    if (!url || seen.has(url)) {
      continue;
    }
    seen.add(url);
    const priority = classifyBiliMediaUrlPriority(url);
    const entry = { url, priority, index: index++ };
    if (excludeP2p && isBiliP2pMediaUrl(url)) {
      excludedP2p.push(entry);
      continue;
    }
    primary.push(entry);
  }

  const chosen = primary.length > 0 || !fallbackToP2pIfEmpty ? primary : excludedP2p;
  chosen.sort((a, b) => a.priority - b.priority || a.index - b.index);
  return chosen.map((entry) => entry.url);
}

export function prioritizeDashAudioCandidateUrls(
  track: DashAudioTrackLike | null | undefined,
  options: PrioritizeBiliMediaUrlsOptions = {}
): string[] {
  if (!track) {
    return [];
  }
  return prioritizeBiliMediaUrls(
    [
      track.baseUrl,
      track.base_url,
      ...(Array.isArray(track.backupUrl) ? track.backupUrl : []),
      ...(Array.isArray(track.backup_url) ? track.backup_url : [])
    ],
    options
  );
}
