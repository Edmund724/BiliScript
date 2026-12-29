const publicParams = new Map([
  ["/x/web-interface/view", ["aid", "bvid"]],
  ["/x/tag/archive/tags", ["aid", "bvid"]],
  ["/x/player/v2", ["aid", "bvid", "cid"]],
  ["/x/player/wbi/v2", ["aid", "bvid", "cid"]],
  ["/x/v2/dm/view", ["aid", "oid", "type"]],
  ["/x/v2/reply/main", ["oid", "type", "mode", "ps", "pn"]],
  ["/x/v2/reply/reply", ["oid", "type", "root", "ps", "pn"]],
  ["/x/article/view", ["id"]],
  ["/x/polymer/web-dynamic/v1/opus/detail", ["id", "features"]]
]);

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
  if (url.hostname === "aisubtitle.hdslb.com") {
    return !url.search && /^\/bfs\/(?:ai_subtitle\/prod\/[a-f0-9]{32,80}|subtitle\/[a-f0-9]{40}\.json)$/i.test(url.pathname);
  }
  const allowed = publicParams.get(url.pathname);
  if (url.hostname !== "api.bilibili.com" || !allowed || !url.searchParams.size) return false;
  for (const [key, value] of url.searchParams) {
    if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1) return false;
    if (key === "bvid") {
      if (!/^BV[\da-zA-Z]{10}$/.test(value)) return false;
    } else if (key === "features") {
      if (value !== "htmlNewStyle") return false;
    } else if (!/^\d{1,20}$/.test(value)) {
      return false;
    }
  }
  return true;
}
