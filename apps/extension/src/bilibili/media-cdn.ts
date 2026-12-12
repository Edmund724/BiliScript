const UPOS_HOST_RE = /^upos-/i;
const BILI_CDN_HOST_RE = /(?:^|\.)(?:bilivideo\.com|bilivideo\.cn|akamaized\.net)$/i;
const MCDN_HOST_RE = /(?:^|\.)mcdn\.bilivideo\.cn$/i;
const PCDN_HOST_RE = /(?:^|\.)(?:szbdyd\.com|biliapi\.net)$/i;
const REGIONAL_EDGE_HOST_RE = /^cn-[a-z0-9-]+-\d+-\d+\.bilivideo\.(?:com|cn)$/i;

export function extractMediaHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function classifyBiliMediaUrlPriority(rawUrl: string): number {
  const host = extractMediaHost(rawUrl);
  if (!host) {
    return 4;
  }
  if (MCDN_HOST_RE.test(host) || PCDN_HOST_RE.test(host)) {
    return 3;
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
  urls: Iterable<string | null | undefined>
): string[] {
  const seen = new Set<string>();
  const indexed: Array<{ url: string; priority: number; index: number }> = [];
  let index = 0;
  for (const raw of urls) {
    const url = typeof raw === "string" ? raw.trim() : "";
    if (!url || seen.has(url)) {
      continue;
    }
    seen.add(url);
    indexed.push({ url, priority: classifyBiliMediaUrlPriority(url), index: index++ });
  }
  indexed.sort((a, b) => a.priority - b.priority || a.index - b.index);
  return indexed.map((entry) => entry.url);
}
