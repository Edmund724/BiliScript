import { describe, expect, it } from "vitest";
import {
  createEvidenceProvenance,
  formatCommentsToolProvenanceLine,
  formatStaticEvidenceProvenanceLine,
  hasReliableSubtitleTimestamps,
  normalizeEvidenceCommentsStatus,
  resolveEvidenceSubtitleSource,
  resolveStaticEvidenceProvenance,
  resolveTimestampsReliable
} from "../../apps/extension/src/shared/provenance.js";

describe("EvidenceProvenance 跨站点归一化契约", () => {
  it("resolveEvidenceSubtitleSource 精确区分 native_cc / ai_subtitle / offscreen_asr / none", () => {
    expect(
      resolveEvidenceSubtitleSource({
        site: "bilibili",
        track: { id: "t1", lan: "zh-CN", lanDoc: "中文", subtitleUrl: "https://s/1.json", source: "player-wbi-v2", origin: "bilibili" },
        hasSubtitles: true
      })
    ).toBe("native_cc");

    expect(
      resolveEvidenceSubtitleSource({
        site: "bilibili",
        track: { id: "t2", lan: "ai-zh", lanDoc: "中文（自动生成）", subtitleUrl: "https://s/2.json", source: "player-wbi-v2", origin: "bilibili" },
        hasSubtitles: true
      })
    ).toBe("ai_subtitle");

    expect(
      resolveEvidenceSubtitleSource({
        site: "youtube",
        track: { id: "yt-cc-en", lan: "en", lanDoc: "English", subtitleUrl: "https://www.youtube.com/api/timedtext?v=abc", source: "youtube-cc", origin: "youtube", site: "youtube" },
        hasSubtitles: true
      })
    ).toBe("native_cc");

    expect(
      resolveEvidenceSubtitleSource({
        site: "youtube",
        track: { id: "yt-auto-a.en", lan: "en", lanDoc: "English", subtitleUrl: "https://www.youtube.com/api/timedtext?v=abc&kind=asr", source: "youtube-auto", origin: "youtube", kind: "asr", site: "youtube" },
        hasSubtitles: true
      })
    ).toBe("ai_subtitle");

    expect(
      resolveEvidenceSubtitleSource({
        site: "youtube",
        track: { id: "yt-tlang-yt-auto-en-zh-Hans", lan: "zh-Hans", subtitleUrl: "https://www.youtube.com/api/timedtext?v=abc&tlang=zh-Hans", origin: "youtube", site: "youtube" },
        hasSubtitles: true
      })
    ).toBe("ai_subtitle");

    expect(
      resolveEvidenceSubtitleSource({
        site: "bilibili",
        track: { id: "asr", lan: "asr-zh", lanDoc: "自配平台转写（中文）", subtitleUrl: "", source: "asr", origin: "asr" },
        hasSubtitles: true
      })
    ).toBe("offscreen_asr");

    expect(
      resolveEvidenceSubtitleSource({
        site: "bilibili",
        language: "语音转写（中文）",
        hasSubtitles: true
      })
    ).toBe("offscreen_asr");

    expect(
      resolveEvidenceSubtitleSource({
        site: "youtube",
        explicitSource: "asr",
        trackId: "asr",
        language: "自配平台转写",
        hasSubtitles: true
      })
    ).toBe("offscreen_asr");

    expect(
      resolveEvidenceSubtitleSource({
        site: "bilibili",
        explicitSource: "native_cc",
        hasSubtitles: false
      })
    ).toBe("none");
  });

  it("hasReliableSubtitleTimestamps 与 resolveTimestampsReliable 识别退化/缺失/显式不可靠时间戳", () => {
    expect(hasReliableSubtitleTimestamps([])).toBe(false);
    expect(hasReliableSubtitleTimestamps([{ from: 0, to: 0 }])).toBe(false);
    expect(
      hasReliableSubtitleTimestamps([
        { from: 0, to: 0 },
        { from: 0, to: 0 }
      ])
    ).toBe(false);
    expect(
      hasReliableSubtitleTimestamps([
        { from: 5, to: 5 },
        { from: 5, to: 5 }
      ])
    ).toBe(false);
    expect(hasReliableSubtitleTimestamps([{ from: -1, to: 4 }])).toBe(false);
    expect(hasReliableSubtitleTimestamps([{ from: 10, to: 5 }])).toBe(false);
    expect(hasReliableSubtitleTimestamps([{ from: Number.NaN, to: 5 }])).toBe(false);
    expect(hasReliableSubtitleTimestamps([{ from: null, to: 5 }])).toBe(false);
    expect(hasReliableSubtitleTimestamps([{ from: "", to: 5 }])).toBe(false);
    expect(hasReliableSubtitleTimestamps([{ from: "   ", to: 5 }])).toBe(false);
    expect(hasReliableSubtitleTimestamps([{ from: false, to: true }])).toBe(false);
    expect(hasReliableSubtitleTimestamps([{ from: "0", to: "5" }])).toBe(true);
    expect(
      resolveTimestampsReliable({
        subtitleSource: "native_cc",
        summary: { count: 2, from: "" as unknown as number, to: 10 }
      })
    ).toBe(false);
    expect(
      resolveTimestampsReliable({
        subtitleSource: "native_cc",
        summary: { count: 2, from: "   " as unknown as number, to: 10 }
      })
    ).toBe(false);
    expect(
      resolveTimestampsReliable({
        subtitleSource: "native_cc",
        summary: { count: 2, from: false as unknown as number, to: true as unknown as number }
      })
    ).toBe(false);

    expect(hasReliableSubtitleTimestamps([{ from: 0, to: 4 }])).toBe(true);
    expect(hasReliableSubtitleTimestamps([{ from: 12, to: 12 }])).toBe(true);
    expect(
      hasReliableSubtitleTimestamps([
        { from: 0, to: 5 },
        { from: 5, to: 12 }
      ])
    ).toBe(true);

    expect(
      resolveTimestampsReliable({
        subtitleSource: "none",
        items: [{ from: 0, to: 5 }]
      })
    ).toBe(false);
    expect(
      resolveTimestampsReliable({
        subtitleSource: "offscreen_asr",
        items: [{ from: 0, to: 5 }],
        explicitReliable: false
      })
    ).toBe(false);
    expect(
      resolveTimestampsReliable({
        subtitleSource: "native_cc",
        items: [
          { from: 0, to: 0 },
          { from: 0, to: 0 }
        ]
      })
    ).toBe(false);
    expect(
      resolveTimestampsReliable({
        subtitleSource: "offscreen_asr",
        items: [
          { from: 0, to: 3 },
          { from: 3, to: 9 }
        ]
      })
    ).toBe(true);
    expect(
      resolveStaticEvidenceProvenance({
        site: "bilibili",
        selectedSubtitleId: "s1",
        subtitleBody: [{ from: 0, to: 5 }],
        ...({ includeTimestampInBody: false } as Record<string, unknown>)
      }).timestampsReliable
    ).toBe(true);
    expect(
      resolveStaticEvidenceProvenance({
        site: "bilibili",
        selectedSubtitleId: "asr",
        subtitleLang: "自配平台转写（中文）",
        timestampsReliable: false,
        subtitleBody: [{ from: 0, to: 5 }]
      }).timestampsReliable
    ).toBe(false);
    expect(
      resolveStaticEvidenceProvenance({
        site: "bilibili",
        selectedSubtitleId: "asr",
        subtitleLang: "自配平台转写（中文）",
        subtitleBody: [
          { from: 0, to: 0 },
          { from: 0, to: 0 }
        ]
      }).timestampsReliable
    ).toBe(false);
  });

  it("normalizeEvidenceCommentsStatus 覆盖全部五态（present / empty / fetch_failed / disabled / unsupported）", () => {
    expect(normalizeEvidenceCommentsStatus("present", { comments: [{ uname: "u" }] })).toBe("present");
    expect(normalizeEvidenceCommentsStatus("present", { comments: [] })).toBe("empty");
    expect(normalizeEvidenceCommentsStatus("empty", { comments: [] })).toBe("empty");
    expect(normalizeEvidenceCommentsStatus("fetch_failed", { comments: [{ uname: "u" }] })).toBe("fetch_failed");
    expect(normalizeEvidenceCommentsStatus("empty", { comments: [], error: "-352" })).toBe("fetch_failed");
    expect(normalizeEvidenceCommentsStatus("present", { comments: [{ uname: "u" }], enabled: false })).toBe("disabled");
    expect(normalizeEvidenceCommentsStatus("disabled")).toBe("disabled");
    expect(normalizeEvidenceCommentsStatus("present", { comments: [{ uname: "u" }], supported: false })).toBe("unsupported");
    expect(normalizeEvidenceCommentsStatus("unsupported", { enabled: false })).toBe("unsupported");
  });

  it("createEvidenceProvenance 对称处理 B 站与 YouTube 全部字段组合", () => {
    expect(
      createEvidenceProvenance({
        site: "bilibili",
        track: { id: "ai-1", lan: "ai-zh", subtitleUrl: "https://s/ai.json", origin: "bilibili" },
        hasSubtitles: true,
        items: [{ from: 1, to: 4 }],
        tags: ["Rust"],
        tagsStatus: "present",
        commentsStatus: "present",
        comments: [{ uname: "a" }]
      })
    ).toEqual({
      subtitleSource: "ai_subtitle",
      timestampsReliable: true,
      tagsStatus: "present",
      commentsStatus: "present"
    });

    expect(
      createEvidenceProvenance({
        site: "youtube",
        track: { id: "yt-cc-en", lan: "en", source: "youtube-cc", origin: "youtube", site: "youtube" },
        hasSubtitles: true,
        items: [{ from: 2, to: 6 }],
        tags: ["Ignored"],
        tagsStatus: "present",
        commentsEnabled: false
      })
    ).toEqual({
      subtitleSource: "native_cc",
      timestampsReliable: true,
      tagsStatus: "unsupported",
      commentsStatus: "disabled"
    });

    expect(
      createEvidenceProvenance({
        site: "bilibili",
        hasSubtitles: false,
        tags: [],
        tagsStatus: "fetch_failed",
        commentsStatus: "fetch_failed",
        commentsError: "风控"
      })
    ).toEqual({
      subtitleSource: "none",
      timestampsReliable: false,
      tagsStatus: "fetch_failed",
      commentsStatus: "fetch_failed"
    });
  });

  it("静态来源摘要单行确定性格式化不包含 commentsStatus，评论工具回执显式携带 commentsStatus", () => {
    const staticProv = resolveStaticEvidenceProvenance({
      site: "youtube",
      selectedSubtitleId: "yt-auto-en",
      subtitleOptions: [
        { id: "yt-auto-en", lan: "en", subtitleUrl: "https://www.youtube.com/api/timedtext?kind=asr", source: "youtube-auto", origin: "youtube", kind: "asr", site: "youtube" }
      ],
      subtitleBody: [{ from: 0, to: 4 }],
      tags: ["ShouldBeUnsupported"]
    });
    expect(staticProv).toEqual({
      subtitleSource: "ai_subtitle",
      timestampsReliable: true,
      tagsStatus: "unsupported"
    });
    const line = formatStaticEvidenceProvenanceLine(staticProv);
    expect(line).toBe("证据来源：subtitleSource=ai_subtitle | timestampsReliable=true | tagsStatus=unsupported");
    expect(line).not.toContain("\n");
    expect(line).not.toContain("commentsStatus");

    expect(formatCommentsToolProvenanceLine("present")).toBe("证据状态：commentsStatus=present");
    expect(formatCommentsToolProvenanceLine("empty")).toBe("证据状态：commentsStatus=empty");
    expect(formatCommentsToolProvenanceLine("fetch_failed")).toBe("证据状态：commentsStatus=fetch_failed");
  });
});
