const publicParams = new Map([
  ["/x/web-interface/view", ["aid", "bvid"]],
  ["/x/tag/archive/tags", ["aid", "bvid"]],
  ["/x/player/v2", ["aid", "bvid", "cid"]],
  ["/x/player/wbi/v2", ["aid", "bvid", "cid"]],
  ["/x/v2/dm/view", ["aid", "oid", "type"]],
  ["/x/v2/reply/main", ["oid", "type", "mode", "ps", "pn"]],
  ["/x/v2/reply/reply", ["oid", "type", "root", "ps", "pn"]],
  ["/x/article/view", ["id"]]
]);

const dynamicFeatures = new Map([
  ["/x/polymer/web-dynamic/v1/opus/detail", "htmlNewStyle"],
  ["/x/polymer/web-dynamic/v1/detail", "onlyfansAssetsV2"]
]);

export function isBridgePublicSubtitleUrl(raw: string): boolean {
  return /^https:\/\/aisubtitle\.hdslb\.com\/bfs\/(?:ai_subtitle\/prod\/\d{0,40}[a-fA-F0-9]{32}|subtitle\/[a-fA-F0-9]{40}\.json)$/.test(raw);
}

export function publicDmUrl(aid: string, cid: string): string {
  return "https://api.bilibili.com/x/v2/dm/view?aid=" + aid + "&oid=" + cid + "&type=1";
}

export function isBridgePublicBiliUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username || url.password || url.hash || url.protocol !== "https:" || url.port) return false;
  if (url.hostname === "aisubtitle.hdslb.com") return isBridgePublicSubtitleUrl(raw);
  if (url.hostname !== "api.bilibili.com") return false;
  const features = dynamicFeatures.get(url.pathname);
  if (features) {
    return url.searchParams.size === 2 &&
      /^[1-9]\d{0,19}$/.test(url.searchParams.get("id") ?? "") &&
      url.searchParams.get("features") === features;
  }
  const allowed = publicParams.get(url.pathname);
  if (!allowed || !url.searchParams.size) return false;
  for (const [key, value] of url.searchParams) {
    if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1) return false;
    if (key === "bvid") {
      if (!/^BV[\da-zA-Z]{10}$/.test(value)) return false;
    } else if (!/^\d{1,20}$/.test(value)) {
      return false;
    }
  }
  return true;
}
