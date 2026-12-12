import { describe, expect, it } from "vitest";
import {
  isBvid,
  isCid,
  isContextKey,
  isConversationId,
  isSourceKey,
  isTrackKey,
  isVideoKey,
  isYoutubeVideoId,
  parseBvid,
  parseCid,
  parseContextKey,
  parseConversationId,
  parseSourceKey,
  parseTrackKey,
  parseVideoKey,
  parseYoutubeVideoId
} from "../../apps/extension/src/shared/brand.js";
import {
  YOUTUBE_UNIT_CID,
  encodeVideoStorageBvid,
  resolveVideoStorageKey
} from "../../apps/extension/src/shared/site.js";
import {
  createBiliVideoRef,
  createYoutubeVideoRef,
  formatVideoRefDisplayId,
  fromLegacyVideoStoragePair,
  fromVideoStorageKey,
  isBiliVideoRef,
  isSameVideoRef,
  isVideoRef,
  isYoutubeVideoRef,
  parseVideoRef,
  toLegacyVideoStoragePair,
  toVideoStorageBvid,
  toVideoStorageIdentity,
  toVideoStorageKey
} from "../../apps/extension/src/shared/video-ref.js";
import {
  buildSegmentedTrackMapKey,
  buildSubtitlePageId,
  buildSubtitleTrackId,
  buildTranslatedTrackMapKey
} from "../../apps/extension/src/subtitle/idb-store.js";
import {
  buildSubtitleSourceKey,
  subtitleSourceKey,
  trackTranslatedSlotId
} from "../../apps/extension/src/subtitle/source-key.js";
import { resolveHighlightVideoKey } from "../../apps/extension/src/notes/highlights-store.js";
import { buildContextKey, generateConversationId } from "../../apps/extension/src/ai/conversation.js";

const BILI_BVID = "BV1xx411c7mD";
const BILI_CID = "987654321";
const YT_ID = "dQw4w9WgXcQ";
const YT_UNDERSCORE_ID = "_a_b-C12_34";
const YT_HYPHEN_ID = "-_987654321";

function mustPresent<T>(value: T | null, label: string): T {
  if (value === null) {
    throw new Error(`Expected non-null ${label}`);
  }
  return value;
}

describe("shared/brand 品牌类型守卫与解析器", () => {
  it("isBvid / parseBvid 匹配 B 站 BV 格式并拒绝非法输入", () => {
    for (const valid of [BILI_BVID, "BV1abc", "BV1test000000", "BV1grace000001"]) {
      expect(isBvid(valid)).toBe(true);
      expect(parseBvid(valid)).toBe(valid);
    }
    expect(parseBvid(`  ${BILI_BVID}  `)).toBe(BILI_BVID);
    expect(isBvid(` ${BILI_BVID} `)).toBe(false);

    for (const invalid of ["", "   ", "BV", "bv1xx411c7mD", "BV1_bad", "BV1 abc", YT_ID, "yt~dQw4w9WgXcQ", 123, null, undefined]) {
      expect(isBvid(invalid)).toBe(false);
      expect(parseBvid(invalid)).toBeNull();
    }
  });

  it("isCid / parseCid 仅接受正整数 B 站 cid，严格拒绝 yt 与非正数", () => {
    for (const valid of ["1", "42", "101", BILI_CID]) {
      expect(isCid(valid)).toBe(true);
      expect(parseCid(valid)).toBe(valid);
    }
    expect(parseCid(" 12345 ")).toBe("12345");
    expect(parseCid(12345)).toBe("12345");
    expect(isCid(12345)).toBe(false);
    expect(isCid(" 12345 ")).toBe(false);

    for (const invalid of [YOUTUBE_UNIT_CID, "yt", "0", "01", "-1", "1.5", "", "   ", "abc", 0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) {
      expect(isCid(invalid)).toBe(false);
      expect(parseCid(invalid)).toBeNull();
    }
  });

  it("isYoutubeVideoId / parseYoutubeVideoId 匹配 11 位字符集并拒绝 yt~ 编码键与 BV 号", () => {
    for (const valid of [YT_ID, YT_UNDERSCORE_ID, YT_HYPHEN_ID, "aB_1-cD2eFg"]) {
      expect(isYoutubeVideoId(valid)).toBe(true);
      expect(parseYoutubeVideoId(valid)).toBe(valid);
    }
    expect(parseYoutubeVideoId(` ${YT_ID} `)).toBe(YT_ID);
    expect(isYoutubeVideoId(` ${YT_ID} `)).toBe(false);

    const encoded = encodeVideoStorageBvid("youtube", YT_ID);
    for (const invalid of ["", "short", "tooLong12345", "invalid!chr", encoded, BILI_BVID, 12345678901, null, undefined]) {
      expect(isYoutubeVideoId(invalid)).toBe(false);
      expect(parseYoutubeVideoId(invalid)).toBeNull();
    }
  });

  it("VideoKey / SourceKey / TrackKey / ConversationId 守卫与解析器校验非空且去首尾空白", () => {
    expect(isVideoKey("BV1abc:101")).toBe(true);
    expect(isVideoKey("yt~_a:yt")).toBe(true);
    expect(isVideoKey(" BV1abc ")).toBe(false);
    expect(parseVideoKey(" BV1abc ")).toBe("BV1abc");
    expect(parseVideoKey("   ")).toBeNull();
    expect(parseVideoKey(42)).toBeNull();

    expect(isSourceKey("id_en")).toBe(true);
    expect(isSourceKey(" id_en")).toBe(false);
    expect(parseSourceKey(" id_en ")).toBe("id_en");
    expect(parseSourceKey("")).toBeNull();
    expect(parseSourceKey(null)).toBeNull();

    expect(isTrackKey("BV1abc:1::raw::id_en")).toBe(true);
    expect(isTrackKey("id_en:seg1 ")).toBe(false);
    expect(parseTrackKey(" id_en:seg1 ")).toBe("id_en:seg1");
    expect(parseTrackKey("   ")).toBeNull();
    expect(parseTrackKey(undefined)).toBeNull();

    expect(isConversationId("conv_123")).toBe(true);
    expect(isConversationId("live:BV1abc:1")).toBe(true);
    expect(isConversationId(" conv_123")).toBe(false);
    expect(parseConversationId(" conv_123 ")).toBe("conv_123");
    expect(parseConversationId("")).toBeNull();
    expect(parseConversationId({})).toBeNull();

    expect(isContextKey("video:BV1abc|101")).toBe(true);
    expect(isContextKey("video:youtube:dQw4w9WgXcQ")).toBe(true);
    expect(isContextKey(" video:BV1abc|101")).toBe(false);
    expect(parseContextKey(" video:BV1abc|101 ")).toBe("video:BV1abc|101");
    expect(parseContextKey("")).toBeNull();
    expect(parseContextKey("   ")).toBeNull();
    expect(parseContextKey(null)).toBeNull();
  });

  it("既有生产者输出全部通过对应品牌守卫校验", () => {
    const sourceKey = buildSubtitleSourceKey("track-en", "", "en");
    expect(isSourceKey(sourceKey)).toBe(true);
    expect(isSourceKey(subtitleSourceKey({ kind: "asr", providerId: "p1", model: "m1", lang: "auto" }))).toBe(true);

    const pageId = buildSubtitlePageId(BILI_BVID, BILI_CID, "bilibili");
    expect(isVideoKey(pageId)).toBe(true);
    expect(isTrackKey(buildSubtitleTrackId(pageId, "raw", sourceKey))).toBe(true);
    expect(isTrackKey(buildSegmentedTrackMapKey(sourceKey, "seg_v1"))).toBe(true);
    expect(isTrackKey(buildTranslatedTrackMapKey(sourceKey, "zh-CN", "tr_v1"))).toBe(true);
    expect(isTrackKey(trackTranslatedSlotId(sourceKey, "zh-CN"))).toBe(true);

    expect(isConversationId(generateConversationId())).toBe(true);
    expect(isContextKey(buildContextKey({ bvid: BILI_BVID, cid: BILI_CID }))).toBe(true);
    expect(isContextKey(buildContextKey({ site: "youtube", bvid: YT_ID }))).toBe(true);
  });
});

describe("shared/video-ref 判别联合构造、解析与边界转换", () => {
  it("createBiliVideoRef 与 createYoutubeVideoRef 经校验守卫构造合法引用", () => {
    const bili = createBiliVideoRef({ bvid: ` ${BILI_BVID} `, cid: 12345 });
    expect(bili).toEqual({ site: "bilibili", bvid: BILI_BVID, cid: "12345" });
    expect(isBiliVideoRef(bili)).toBe(true);
    expect(isYoutubeVideoRef(bili)).toBe(false);
    expect(isVideoRef(bili)).toBe(true);

    expect(createBiliVideoRef({ bvid: BILI_BVID, cid: YOUTUBE_UNIT_CID })).toBeNull();
    expect(createBiliVideoRef({ bvid: YT_ID, cid: "12345" })).toBeNull();
    expect(createBiliVideoRef({ bvid: BILI_BVID, cid: "" })).toBeNull();

    const yt = createYoutubeVideoRef(` ${YT_UNDERSCORE_ID} `);
    expect(yt).toEqual({ site: "youtube", videoId: YT_UNDERSCORE_ID });
    expect(isYoutubeVideoRef(yt)).toBe(true);
    expect(isBiliVideoRef(yt)).toBe(false);
    expect(isVideoRef(yt)).toBe(true);

    expect(createYoutubeVideoRef(encodeVideoStorageBvid("youtube", YT_UNDERSCORE_ID))).toBeNull();
    expect(createYoutubeVideoRef(BILI_BVID)).toBeNull();
    expect(createYoutubeVideoRef("too-short")).toBeNull();
  });

  it("isBiliVideoRef / isYoutubeVideoRef / isVideoRef 拒绝非法结构对象", () => {
    expect(isVideoRef(null)).toBe(false);
    expect(isVideoRef([])).toBe(false);
    expect(isBiliVideoRef({ site: "bilibili", bvid: BILI_BVID, cid: YOUTUBE_UNIT_CID })).toBe(false);
    expect(isYoutubeVideoRef({ site: "youtube", videoId: "short" })).toBe(false);
  });

  it("parseVideoRef 支持结构化 VideoRef 与边界载荷，并拒绝矛盾或未知站点", () => {
    expect(parseVideoRef({ site: "bilibili", bvid: BILI_BVID, cid: BILI_CID })).toEqual({
      site: "bilibili",
      bvid: BILI_BVID,
      cid: BILI_CID
    });
    expect(parseVideoRef({ site: "youtube", videoId: YT_ID })).toEqual({
      site: "youtube",
      videoId: YT_ID
    });
    expect(parseVideoRef({ videoId: YT_UNDERSCORE_ID })).toEqual({
      site: "youtube",
      videoId: YT_UNDERSCORE_ID
    });
    expect(parseVideoRef({ bvid: YT_ID, cid: YOUTUBE_UNIT_CID })).toEqual({
      site: "youtube",
      videoId: YT_ID
    });
    expect(parseVideoRef({ bvid: encodeVideoStorageBvid("youtube", YT_UNDERSCORE_ID), cid: YOUTUBE_UNIT_CID })).toEqual({
      site: "youtube",
      videoId: YT_UNDERSCORE_ID
    });
    expect(parseVideoRef({ site: "youtube", bvid: YT_ID })).toEqual({
      site: "youtube",
      videoId: YT_ID
    });
    expect(parseVideoRef({ bvid: BILI_BVID, cid: 42 })).toEqual({
      site: "bilibili",
      bvid: BILI_BVID,
      cid: "42"
    });

    expect(parseVideoRef({ site: "bilibili", videoId: YT_ID })).toBeNull();
    expect(parseVideoRef({ site: "bilibili", bvid: BILI_BVID, cid: YOUTUBE_UNIT_CID })).toBeNull();
    expect(parseVideoRef({ site: "vimeo", bvid: BILI_BVID, cid: "1" })).toBeNull();
    expect(parseVideoRef(null)).toBeNull();
    expect(parseVideoRef("BV1xx411c7mD")).toBeNull();
  });

  it("fromLegacyVideoStoragePair / toLegacyVideoStoragePair 与旧 { bvid, cid: yt } 及 yt~ 存储键完全往返", () => {
    const biliRef = mustPresent(createBiliVideoRef({ bvid: BILI_BVID, cid: BILI_CID }), "biliRef");
    const ytRefA = mustPresent(createYoutubeVideoRef(YT_UNDERSCORE_ID), "ytRefA");
    const ytRefB = mustPresent(createYoutubeVideoRef(YT_HYPHEN_ID), "ytRefB");

    const biliPair = toLegacyVideoStoragePair(biliRef);
    expect(biliPair).toEqual({ bvid: BILI_BVID, cid: BILI_CID });
    expect(fromLegacyVideoStoragePair(biliPair)).toEqual(biliRef);

    const ytPairA = toLegacyVideoStoragePair(ytRefA);
    expect(ytPairA).toEqual({ bvid: YT_UNDERSCORE_ID, cid: YOUTUBE_UNIT_CID });
    expect(fromLegacyVideoStoragePair(ytPairA)).toEqual(ytRefA);

    const encodedA = encodeVideoStorageBvid("youtube", YT_UNDERSCORE_ID);
    const encodedB = encodeVideoStorageBvid("youtube", YT_HYPHEN_ID);
    expect(fromLegacyVideoStoragePair({ bvid: encodedA, cid: YOUTUBE_UNIT_CID })).toEqual(ytRefA);
    expect(fromLegacyVideoStoragePair({ bvid: encodedA })).toEqual(ytRefA);
    expect(fromLegacyVideoStoragePair({ bvid: encodedB, site: "youtube" })).toEqual(ytRefB);
    expect(fromLegacyVideoStoragePair({ bvid: YT_UNDERSCORE_ID, cid: "99999", site: "youtube" })).toEqual(ytRefA);

    expect(fromLegacyVideoStoragePair({ bvid: BILI_BVID, cid: YOUTUBE_UNIT_CID, site: "bilibili" })).toBeNull();
    expect(fromLegacyVideoStoragePair({ bvid: encodedA, cid: "123", site: "bilibili" })).toBeNull();
    expect(fromLegacyVideoStoragePair({ bvid: BILI_BVID, cid: YOUTUBE_UNIT_CID })).toBeNull();
    expect(fromLegacyVideoStoragePair({ bvid: BILI_BVID })).toBeNull();
    expect(fromLegacyVideoStoragePair(null)).toBeNull();
  });

  it("toVideoStorageIdentity / toVideoStorageBvid / toVideoStorageKey 与既有存储键按字节一致且可往返", () => {
    const biliP1 = mustPresent(createBiliVideoRef({ bvid: BILI_BVID, cid: "101" }), "biliP1");
    const biliP2 = mustPresent(createBiliVideoRef({ bvid: BILI_BVID, cid: "202" }), "biliP2");
    const ytRef = mustPresent(createYoutubeVideoRef(YT_UNDERSCORE_ID), "ytRef");

    expect(toVideoStorageIdentity(biliP1)).toEqual(resolveVideoStorageKey("bilibili", BILI_BVID, "101"));
    expect(toVideoStorageIdentity(ytRef)).toEqual(resolveVideoStorageKey("youtube", YT_UNDERSCORE_ID, YOUTUBE_UNIT_CID));

    expect(toVideoStorageBvid(biliP1)).toBe(resolveHighlightVideoKey(BILI_BVID, "", "bilibili"));
    expect(toVideoStorageBvid(ytRef)).toBe(resolveHighlightVideoKey(YT_UNDERSCORE_ID, "", "youtube"));
    expect(toVideoStorageBvid(ytRef)).toBe("yt~~ua~ub-C12~u34");

    const biliKey1 = toVideoStorageKey(biliP1);
    const biliKey2 = toVideoStorageKey(biliP2);
    const ytKey = toVideoStorageKey(ytRef);
    expect(biliKey1).toBe(buildSubtitlePageId(BILI_BVID, "101", "bilibili"));
    expect(biliKey2).toBe(buildSubtitlePageId(BILI_BVID, "202", "bilibili"));
    expect(biliKey1).not.toBe(biliKey2);
    expect(ytKey).toBe(buildSubtitlePageId(YT_UNDERSCORE_ID, YOUTUBE_UNIT_CID, "youtube"));
    expect(ytKey).toBe("yt~~ua~ub-C12~u34:yt");

    expect(fromVideoStorageKey(biliKey1)).toEqual(biliP1);
    expect(fromVideoStorageKey(ytKey)).toEqual(ytRef);
    expect(fromVideoStorageKey("invalid-no-colon")).toBeNull();
    expect(fromVideoStorageKey("a:b:c")).toBeNull();
  });

  it("formatVideoRefDisplayId 与 isSameVideoRef 正确区分双站与分 P", () => {
    const biliP1 = mustPresent(createBiliVideoRef({ bvid: BILI_BVID, cid: "101" }), "biliP1");
    const biliP1Copy = mustPresent(createBiliVideoRef({ bvid: BILI_BVID, cid: 101 }), "biliP1Copy");
    const biliP2 = mustPresent(createBiliVideoRef({ bvid: BILI_BVID, cid: "202" }), "biliP2");
    const ytA = mustPresent(createYoutubeVideoRef(YT_ID), "ytA");
    const ytACopy = mustPresent(createYoutubeVideoRef(YT_ID), "ytACopy");
    const ytB = mustPresent(createYoutubeVideoRef(YT_UNDERSCORE_ID), "ytB");

    expect(formatVideoRefDisplayId(biliP1)).toBe(`${BILI_BVID}:101`);
    expect(formatVideoRefDisplayId(ytA)).toBe(`youtube:${YT_ID}`);

    expect(isSameVideoRef(biliP1, biliP1Copy)).toBe(true);
    expect(isSameVideoRef(biliP1, biliP2)).toBe(false);
    expect(isSameVideoRef(ytA, ytACopy)).toBe(true);
    expect(isSameVideoRef(ytA, ytB)).toBe(false);
    expect(isSameVideoRef(biliP1, ytA)).toBe(false);
  });

  it("番剧 pgc~<epId> 与课堂 cheese~<epId> 双射存储键不含 _ 与 :，且展示标识不泄漏存储前缀", () => {
    const pgcRef = mustPresent(createBiliVideoRef({ bvid: "pgc~229832", cid: "778899" }), "pgcRef");
    const cheeseRef = mustPresent(createBiliVideoRef({ bvid: "cheese~10086", cid: "665544" }), "cheeseRef");

    expect(pgcRef.bvid).not.toMatch(/[_:]/);
    expect(cheeseRef.bvid).not.toMatch(/[_:]/);

    const pgcKey = toVideoStorageKey(pgcRef);
    const cheeseKey = toVideoStorageKey(cheeseRef);
    expect(pgcKey).toBe("pgc~229832:778899");
    expect(cheeseKey).toBe("cheese~10086:665544");
    expect(fromVideoStorageKey(pgcKey)).toEqual(pgcRef);
    expect(fromVideoStorageKey(cheeseKey)).toEqual(cheeseRef);

    expect(formatVideoRefDisplayId(pgcRef)).toBe("bangumi:ep229832:778899");
    expect(formatVideoRefDisplayId(cheeseRef)).toBe("cheese:ep10086:665544");
    expect(formatVideoRefDisplayId(pgcRef)).not.toContain("pgc~");
    expect(formatVideoRefDisplayId(cheeseRef)).not.toContain("cheese~");
  });
});
