import { describe, expect, it } from "vitest";
import {
  buildCanonicalVideoUrl,
  buildReaderModeUrl,
  cleanVideoUrl,
  computeCurrentClipSignature,
  extractAid,
  extractBvid,
  extractVideoId,
  isBangumiPlayPage,
  isCheesePlayPage,
  isFestivalPage,
  isMedialistPage,
  isPlaylistPage,
  isSupportedBilibiliPage,
  isSupportedVideoPage,
  parseBiliUrlTarget,
  stripReaderModeUrl
} from "../../apps/extension/src/bilibili/video-id-shared.js";
import { parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import {
  createBiliVideoRef,
  createYoutubeVideoRef
} from "@biliscript/core/shared/video-ref";

describe("video-id-shared URL 净化与阅读模式 URL", () => {
  it("普通视频页收敛为规范 /video/BV.../ 并仅保留分 P 参数", () => {
    expect(
      cleanVideoUrl("https://www.bilibili.com/video/BV1abc000000/?p=2&spm_id_from=333.1007&biliscript_reader=1#reply")
    ).toBe("https://www.bilibili.com/video/BV1abc000000/?p=2");
    expect(
      buildReaderModeUrl("https://www.bilibili.com/video/BV1abc000000/?p=2&vd_source=xyz")
    ).toBe("https://www.bilibili.com/video/BV1abc000000/?p=2&biliscript_reader=1");
  });

  it("buildReaderModeUrl 保留评论锚点，进入与退出阅读模式均不丢失 hash", () => {
    const raw =
      "https://www.bilibili.com/video/BV1abc000000/?spm_id_from=333.40164.0.0&vd_source=abc#reply327663574944";

    const readerUrl = buildReaderModeUrl(raw);
    expect(readerUrl).toBe(
      "https://www.bilibili.com/video/BV1abc000000/?biliscript_reader=1#reply327663574944"
    );
    expect(stripReaderModeUrl(readerUrl)).toBe(
      "https://www.bilibili.com/video/BV1abc000000/#reply327663574944"
    );
  });

  it("稍后再看页保留 /list/watchlater（去除尾部斜杠）与上下文参数，剥离追踪参数与 biliscript_reader", () => {
    const raw =
      "https://www.bilibili.com/list/watchlater/?bvid=BV1wl000001&oid=170001&p=2&desc=1&spm_id_from=333.1007&vd_source=abc&share_source=copy_web&utm_source=test&biliscript_reader=1#top";

    expect(cleanVideoUrl(raw)).toBe(
      "https://www.bilibili.com/list/watchlater?bvid=BV1wl000001&oid=170001&p=2&desc=1"
    );
    expect(buildReaderModeUrl(raw)).toBe(
      "https://www.bilibili.com/list/watchlater?bvid=BV1wl000001&oid=170001&p=2&desc=1&biliscript_reader=1"
    );
  });

  it("稍后再看无 bvid 裸地址同样去斜杠并保证 buildReaderModeUrl / stripReaderModeUrl 幂等", () => {
    const bare = "https://www.bilibili.com/list/watchlater/?spm_id_from=333.1007&biliscript_reader=1";
    expect(cleanVideoUrl(bare)).toBe("https://www.bilibili.com/list/watchlater");

    const readerUrl = buildReaderModeUrl(bare);
    expect(readerUrl).toBe("https://www.bilibili.com/list/watchlater?biliscript_reader=1");
    expect(buildReaderModeUrl(readerUrl)).toBe(readerUrl);
    expect(stripReaderModeUrl(readerUrl)).toBe("https://www.bilibili.com/list/watchlater");
  });

  it("活动专题页保留 /festival/<slug>（去尾部斜杠）与 bvid/p 参数，不收敛为 /video/ 且幂等", () => {
    const raw =
      "https://www.bilibili.com/festival/27kaoyanshangan/?bvid=BV1pNyWzAE2f&p=1&spm_id_from=333.40164.0.0&vd_source=abc&utm_source=x&biliscript_reader=1#top";

    expect(extractBvid(raw)).toBe("BV1pNyWzAE2f");
    expect(cleanVideoUrl(raw)).toBe(
      "https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1pNyWzAE2f&p=1"
    );

    const readerUrl = buildReaderModeUrl(raw);
    expect(readerUrl).toBe(
      "https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1pNyWzAE2f&p=1&biliscript_reader=1"
    );
    expect(buildReaderModeUrl(readerUrl)).toBe(readerUrl);
    expect(stripReaderModeUrl(readerUrl)).toBe(
      "https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1pNyWzAE2f&p=1"
    );

    const bare = "https://www.bilibili.com/festival/27kaoyanshangan/?spm_id_from=333.1007&biliscript_reader=1";
    expect(cleanVideoUrl(bare)).toBe("https://www.bilibili.com/festival/27kaoyanshangan");
    const bareReader = buildReaderModeUrl(bare);
    expect(bareReader).toBe("https://www.bilibili.com/festival/27kaoyanshangan?biliscript_reader=1");
    expect(buildReaderModeUrl(bareReader)).toBe(bareReader);
    expect(stripReaderModeUrl(bareReader)).toBe("https://www.bilibili.com/festival/27kaoyanshangan");
  });

  it("isFestivalPage 与受支持页面判定：活动页仅在携带有效 bvid 时视为受支持视频页", () => {
    const withBvid = "https://www.bilibili.com/festival/27kaoyanshangan?bvid=BV1pNyWzAE2f&spm_id_from=333.40164.0.0";
    const bare = "https://www.bilibili.com/festival/27kaoyanshangan";

    expect(isFestivalPage(withBvid)).toBe(true);
    expect(isFestivalPage("https://www.bilibili.com/festival/27kaoyanshangan/")).toBe(true);
    expect(isFestivalPage("https://www.bilibili.com/festival/")).toBe(false);
    expect(isFestivalPage("https://www.bilibili.com/festival")).toBe(false);
    expect(isFestivalPage("https://www.bilibili.com/festival/a/b?bvid=BV1pNyWzAE2f")).toBe(false);
    expect(isFestivalPage("https://example.com/festival/27kaoyanshangan?bvid=BV1pNyWzAE2f")).toBe(false);

    expect(isSupportedVideoPage(withBvid)).toBe(true);
    expect(isSupportedBilibiliPage(withBvid)).toBe(true);
    expect(isSupportedVideoPage(bare)).toBe(false);
    expect(isSupportedBilibiliPage(bare)).toBe(false);
    expect(isSupportedVideoPage("https://www.bilibili.com/festival/27kaoyanshangan?bvid=invalid")).toBe(false);
    expect(isSupportedBilibiliPage("https://www.bilibili.com/festival/27kaoyanshangan?bvid=invalid")).toBe(false);
  });

  it("收藏夹与 UP 主播单 /list/*：支持页判定、URL 净化幂等性与切集签名变化", () => {
    const mlRaw =
      "https://www.bilibili.com/list/ml4110522184/?spm_id_from=333.1387.0.0&oid=117323927129038&bvid=BV1RWaw6jEay&desc=1&sid=99&biliscript_reader=1#top";
    const upRaw = "https://www.bilibili.com/list/123456?bvid=BV1abc000000&oid=456&spm_id_from=333.999";

    expect(isPlaylistPage(mlRaw)).toBe(true);
    expect(isPlaylistPage(upRaw)).toBe(true);
    expect(isPlaylistPage("https://www.bilibili.com/list/")).toBe(false);
    expect(isPlaylistPage("https://www.bilibili.com/list/ml4110522184/extra")).toBe(false);
    expect(isPlaylistPage("https://example.com/list/ml4110522184?bvid=BV1RWaw6jEay")).toBe(false);

    expect(isSupportedVideoPage(mlRaw)).toBe(true);
    expect(isSupportedVideoPage(upRaw)).toBe(true);
    expect(isSupportedBilibiliPage(mlRaw)).toBe(true);
    expect(isSupportedBilibiliPage(upRaw)).toBe(true);

    expect(cleanVideoUrl(mlRaw)).toBe(
      "https://www.bilibili.com/list/ml4110522184?oid=117323927129038&bvid=BV1RWaw6jEay&desc=1&sid=99"
    );
    const readerUrl = buildReaderModeUrl(mlRaw);
    expect(readerUrl).toBe(
      "https://www.bilibili.com/list/ml4110522184?oid=117323927129038&bvid=BV1RWaw6jEay&desc=1&sid=99&biliscript_reader=1"
    );
    expect(buildReaderModeUrl(readerUrl)).toBe(readerUrl);
    expect(stripReaderModeUrl(readerUrl)).toBe(
      "https://www.bilibili.com/list/ml4110522184?oid=117323927129038&bvid=BV1RWaw6jEay&desc=1&sid=99"
    );

    const sig1 = computeCurrentClipSignature(
      "https://www.bilibili.com/list/ml4110522184?oid=117323927129038&bvid=BV1RWaw6jEay"
    );
    const sig2 = computeCurrentClipSignature(
      "https://www.bilibili.com/list/ml4110522184?oid=117323927999999&bvid=BV1next000001"
    );
    expect(sig1).toBe("BV1RWaw6jEay|1");
    expect(sig2).toBe("BV1next000001|1");
    expect(sig1).not.toBe(sig2);
  });

  it("非 B 站或非法 URL 原样回落", () => {
    expect(cleanVideoUrl("https://example.com/list/watchlater?bvid=BV1wl000001")).toBe(
      "https://example.com/list/watchlater?bvid=BV1wl000001"
    );
    expect(cleanVideoUrl("not-a-url")).toBe("not-a-url");
  });

  it("buildCanonicalVideoUrl 直接支持 VideoRef（BiliVideoRef 与 YoutubeVideoRef）并与旧字符串签名一致", () => {
    const biliRef = createBiliVideoRef({ bvid: "BV1xx411c7mD", cid: "101" });
    const ytRef = createYoutubeVideoRef("_a_b-C12_34");
    expect(biliRef).not.toBeNull();
    expect(ytRef).not.toBeNull();
    if (!biliRef || !ytRef) return;

    expect(buildCanonicalVideoUrl(biliRef)).toBe("https://www.bilibili.com/video/BV1xx411c7mD/");
    expect(buildCanonicalVideoUrl(biliRef, 3)).toBe("https://www.bilibili.com/video/BV1xx411c7mD/?p=3");
    expect(buildCanonicalVideoUrl(biliRef, 1, undefined, 95.8)).toBe("https://www.bilibili.com/video/BV1xx411c7mD/?t=95");
    expect(buildCanonicalVideoUrl(biliRef, 3, undefined, 0)).toBe("https://www.bilibili.com/video/BV1xx411c7mD/?p=3&t=0");
    expect(buildCanonicalVideoUrl(ytRef)).toBe("https://www.youtube.com/watch?v=_a_b-C12_34");
    expect(buildCanonicalVideoUrl(ytRef, 3)).toBe("https://www.youtube.com/watch?v=_a_b-C12_34");
    expect(buildCanonicalVideoUrl(ytRef, 1, undefined, 95.8)).toBe("https://www.youtube.com/watch?v=_a_b-C12_34&t=95s");
    expect(buildCanonicalVideoUrl("BV1xx411c7mD", 1, "bilibili", -5)).toBe("https://www.bilibili.com/video/BV1xx411c7mD/");
    expect(buildCanonicalVideoUrl("pgc~229832", 1, "bilibili", 95)).toBe("https://www.bilibili.com/bangumi/play/ep229832?t=95");
    expect(buildCanonicalVideoUrl("cheese~10086", 1, "bilibili", 42)).toBe("https://www.bilibili.com/cheese/play/ep10086?t=42");
  });

  it("番剧、课堂、纯 av 号与旧版 /medialist/play/* 路由准入、目标解析与签名", () => {
    const bangumiEp = "https://www.bilibili.com/bangumi/play/ep229832?spm_id_from=333.999";
    const bangumiSs = "https://www.bilibili.com/bangumi/play/ss28281";
    const cheeseEp = "https://www.bilibili.com/cheese/play/ep10086";
    const cheeseSs = "https://www.bilibili.com/cheese/play/ss5566";
    const avUrl = "https://www.bilibili.com/video/av170001/?p=2&vd_source=abc";
    const medialistBv = "https://www.bilibili.com/medialist/play/ml12345/BV1xx411c7mD?p=2";
    const medialistOid = "https://www.bilibili.com/medialist/play/watchlater?oid=170001&spm_id_from=1";

    expect(isBangumiPlayPage(bangumiEp)).toBe(true);
    expect(isBangumiPlayPage(bangumiSs)).toBe(true);
    expect(isCheesePlayPage(cheeseEp)).toBe(true);
    expect(isCheesePlayPage(cheeseSs)).toBe(true);
    expect(isMedialistPage(medialistBv)).toBe(true);
    expect(isPlaylistPage(medialistOid)).toBe(true);

    for (const url of [bangumiEp, bangumiSs, cheeseEp, cheeseSs, avUrl, medialistBv, medialistOid]) {
      expect(isSupportedBilibiliPage(url)).toBe(true);
      expect(isSupportedVideoPage(url)).toBe(true);
    }

    expect(extractVideoId(bangumiEp)).toBe("pgc~229832");
    expect(extractVideoId(cheeseEp)).toBe("cheese~10086");
    expect(extractAid(avUrl)).toBe("170001");
    expect(extractAid(medialistOid)).toBe("170001");
    expect(extractBvid(medialistBv)).toBe("BV1xx411c7mD");

    expect(parseBiliUrlTarget(bangumiEp)).toEqual({ kind: "bangumi", targetType: "ep", id: "229832" });
    expect(parseBiliUrlTarget(cheeseSs)).toEqual({ kind: "cheese", targetType: "ss", id: "5566" });
    expect(parseBiliUrlTarget(avUrl)).toEqual({ kind: "ugc-av", aid: "170001", pageIndex: 2 });
    expect(parseBiliUrlTarget(medialistOid)).toEqual({ kind: "ugc-av", aid: "170001" });

    expect(cleanVideoUrl(bangumiEp)).toBe("https://www.bilibili.com/bangumi/play/ep229832");
    expect(cleanVideoUrl(avUrl)).toBe("https://www.bilibili.com/video/av170001/?p=2");
    expect(cleanVideoUrl(medialistOid)).toBe("https://www.bilibili.com/medialist/play/watchlater?oid=170001");

    expect(computeCurrentClipSignature(avUrl)).toBe("av170001|2");
    expect(computeCurrentClipSignature(bangumiSs, { kind: "bangumi", epId: "229832", cid: "101" })).toBe(
      "bangumi|ss|28281|229832|101"
    );
    expect(computeCurrentClipSignature(bangumiSs, { kind: "bangumi", epId: "229833", cid: "102" })).toBe(
      "bangumi|ss|28281|229833|102"
    );

    expect(parseBiliTargetInput("https://m.bilibili.com/bangumi/play/ep229832")).toEqual({
      ok: true,
      target: { kind: "bangumi", targetType: "ep", id: "229832" }
    });
    expect(parseBiliTargetInput("https://bilibili.com/cheese/play/ep10086")).toEqual({
      ok: true,
      target: { kind: "cheese", targetType: "ep", id: "10086" }
    });
    expect(parseBiliTargetInput("https://bilibili.com/festival/2026demo?oid=170001")).toEqual({
      ok: true,
      target: { kind: "ugc-av", aid: "170001" }
    });
    expect(extractAid("https://www.bilibili.com/festival/2026demo?oid=170001")).toBe("170001");
  });
});
