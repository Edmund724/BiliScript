import {
  isBiliStorageId,
  isCid,
  isVideoKey,
  isYoutubeVideoId,
  parseBiliStorageId,
  parseCid,
  parseYoutubeVideoId,
  type BiliStorageId,
  type Cid,
  type VideoKey,
  type YoutubeVideoId
} from "./brand.js";
import {
  YOUTUBE_UNIT_CID,
  decodeVideoStorageBvid,
  encodeVideoStorageBvid,
  formatBiliStorageDisplayId,
  isEncodedYoutubeStorageBvid,
  resolveVideoStorageKey,
  type SiteId,
  type VideoStorageKey
} from "./site.js";

export type BiliVideoRef = {
  readonly site: "bilibili";
  readonly bvid: BiliStorageId;
  readonly cid: Cid;
};

export type YoutubeVideoRef = {
  readonly site: "youtube";
  readonly videoId: YoutubeVideoId;
};

export type VideoRef = BiliVideoRef | YoutubeVideoRef;

export interface LegacyVideoStoragePair {
  readonly bvid: string;
  readonly cid: string;
}

export interface LegacyVideoStoragePairInput {
  readonly bvid?: string | undefined;
  readonly cid?: string | number | undefined;
  readonly site?: SiteId | undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isBiliVideoRef(value: unknown): value is BiliVideoRef {
  return (
    isPlainObject(value) &&
    value.site === "bilibili" &&
    isBiliStorageId(value.bvid) &&
    isCid(value.cid)
  );
}

export function isYoutubeVideoRef(value: unknown): value is YoutubeVideoRef {
  return (
    isPlainObject(value) &&
    value.site === "youtube" &&
    isYoutubeVideoId(value.videoId)
  );
}

export function isVideoRef(value: unknown): value is VideoRef {
  return isBiliVideoRef(value) || isYoutubeVideoRef(value);
}

export function createBiliVideoRef(input: {
  readonly bvid: unknown;
  readonly cid: unknown;
}): BiliVideoRef | null {
  const bvid = parseBiliStorageId(input.bvid);
  const cid = parseCid(input.cid);
  if (!bvid || !cid) {
    return null;
  }
  return { site: "bilibili", bvid, cid };
}

export function createYoutubeVideoRef(videoId: unknown): YoutubeVideoRef | null {
  const parsed = parseYoutubeVideoId(videoId);
  if (!parsed) {
    return null;
  }
  return { site: "youtube", videoId: parsed };
}

export function fromLegacyVideoStoragePair(
  pair: LegacyVideoStoragePairInput | null | undefined
): VideoRef | null {
  if (!pair) {
    return null;
  }
  const rawBvid = typeof pair.bvid === "string" ? pair.bvid.trim() : "";
  const rawCid =
    typeof pair.cid === "number"
      ? String(pair.cid)
      : typeof pair.cid === "string"
        ? pair.cid.trim()
        : "";
  if (!rawBvid) {
    return null;
  }
  if (pair.site === "youtube") {
    const decoded = isEncodedYoutubeStorageBvid(rawBvid) ? decodeVideoStorageBvid(rawBvid) : rawBvid;
    return createYoutubeVideoRef(decoded);
  }
  if (pair.site === "bilibili") {
    return createBiliVideoRef({ bvid: rawBvid, cid: rawCid });
  }
  if (rawCid === YOUTUBE_UNIT_CID || isEncodedYoutubeStorageBvid(rawBvid)) {
    const decoded = isEncodedYoutubeStorageBvid(rawBvid) ? decodeVideoStorageBvid(rawBvid) : rawBvid;
    return createYoutubeVideoRef(decoded);
  }
  return createBiliVideoRef({ bvid: rawBvid, cid: rawCid });
}

export function parseVideoRef(input: unknown): VideoRef | null {
  if (!isPlainObject(input)) {
    return null;
  }
  const rawSite = typeof input.site === "string" ? input.site.trim().toLowerCase() : "";
  if (rawSite !== "" && rawSite !== "bilibili" && rawSite !== "youtube") {
    return null;
  }
  const site: SiteId | undefined =
    rawSite === "youtube" ? "youtube" : rawSite === "bilibili" ? "bilibili" : undefined;

  if (typeof input.videoId === "string" && input.videoId.trim() !== "") {
    if (site === "bilibili") {
      return null;
    }
    const trimmed = input.videoId.trim();
    const decoded = isEncodedYoutubeStorageBvid(trimmed) ? decodeVideoStorageBvid(trimmed) : trimmed;
    return createYoutubeVideoRef(decoded);
  }

  const bvid = typeof input.bvid === "string" ? input.bvid : undefined;
  const cid =
    typeof input.cid === "string" || typeof input.cid === "number" ? input.cid : undefined;
  return fromLegacyVideoStoragePair({ bvid, cid, site });
}

export function toLegacyVideoStoragePair(ref: VideoRef): LegacyVideoStoragePair {
  switch (ref.site) {
    case "bilibili":
      return { bvid: ref.bvid, cid: ref.cid };
    case "youtube":
      return { bvid: ref.videoId, cid: YOUTUBE_UNIT_CID };
    default: {
      const _exhaustive: never = ref;
      return _exhaustive;
    }
  }
}

export function toVideoStorageIdentity(ref: VideoRef): VideoStorageKey {
  switch (ref.site) {
    case "bilibili":
      return resolveVideoStorageKey("bilibili", ref.bvid, ref.cid);
    case "youtube":
      return resolveVideoStorageKey("youtube", ref.videoId, YOUTUBE_UNIT_CID);
    default: {
      const _exhaustive: never = ref;
      return _exhaustive;
    }
  }
}

export function toVideoStorageBvid(ref: VideoRef): VideoKey {
  let encoded: VideoKey | "";
  switch (ref.site) {
    case "bilibili":
      encoded = encodeVideoStorageBvid("bilibili", ref.bvid);
      break;
    case "youtube":
      encoded = encodeVideoStorageBvid("youtube", ref.videoId);
      break;
    default: {
      const _exhaustive: never = ref;
      return _exhaustive;
    }
  }
  if (!isVideoKey(encoded)) {
    throw new Error("Invalid video ref for storage bvid");
  }
  return encoded;
}

export function toVideoStorageKey(ref: VideoRef): VideoKey {
  const identity = toVideoStorageIdentity(ref);
  const key = `${identity.bvid}:${identity.cid}`;
  if (!isVideoKey(key)) {
    throw new Error("Invalid video ref for storage key");
  }
  return key;
}

export function fromVideoStorageKey(key: unknown): VideoRef | null {
  if (typeof key !== "string") {
    return null;
  }
  const trimmed = key.trim();
  const sep = trimmed.indexOf(":");
  if (sep <= 0 || sep !== trimmed.lastIndexOf(":")) {
    return null;
  }
  return fromLegacyVideoStoragePair({
    bvid: trimmed.slice(0, sep),
    cid: trimmed.slice(sep + 1)
  });
}

export function formatVideoRefDisplayId(ref: VideoRef): string {
  switch (ref.site) {
    case "bilibili":
      return `${formatBiliStorageDisplayId(ref.bvid)}:${ref.cid}`;
    case "youtube":
      return `youtube:${ref.videoId}`;
    default: {
      const _exhaustive: never = ref;
      return _exhaustive;
    }
  }
}

export function isSameVideoRef(a: VideoRef, b: VideoRef): boolean {
  switch (a.site) {
    case "bilibili":
      return b.site === "bilibili" && a.bvid === b.bvid && a.cid === b.cid;
    case "youtube":
      return b.site === "youtube" && a.videoId === b.videoId;
    default: {
      const _exhaustive: never = a;
      return _exhaustive;
    }
  }
}
