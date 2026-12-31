import { isRecord } from "@biliscript/core/shared/record";

export const OPEN_COLLECTION_ACTIONS = "open-collection-actions";
export const TAKE_COLLECTION_INTENT = "take-collection-intent";

export type CollectionAction = "summary" | "ask" | "subtitles" | "notes";

export interface CollectionIntent {
  action: CollectionAction;
  bvids: string[];
}

export function isCollectionBvid(value: unknown): value is string {
  return typeof value === "string" && /^BV[0-9A-Za-z]{10}$/.test(value);
}

export function isCollectionPage(href: string): boolean {
  if (!URL.canParse(href)) return false;
  const url = new URL(href);
  return url.origin === "https://space.bilibili.com" && /^\/(?:\d+\/)?favlist\/?$/.test(url.pathname);
}

export function isCollectionIntent(value: unknown): value is CollectionIntent {
  if (!isRecord(value)) return false;
  const { action, bvids } = value;
  return (action === "summary" || action === "ask" || action === "subtitles" || action === "notes") &&
    Array.isArray(bvids) && bvids.length > 0 && bvids.every(isCollectionBvid);
}
