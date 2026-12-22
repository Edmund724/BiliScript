import { beforeEach, describe, expect, it } from "vitest";
import {
  buildNoteTemplateVariables,
  buildNoteTimestampDeepLink,
  buildObsidianUri,
  DEFAULT_NOTE_TEMPLATE,
  DEFAULT_YOUTUBE_NOTE_TEMPLATE,
  LEGACY_DEFAULT_NOTE_TEMPLATE,
  isDefaultNoteTemplate,
  linkifyNoteTimestamps,
  renderNoteTemplate
} from "@biliscript/core/notes/template";
import { NOTE_TEMPLATE_VARIABLES_HELP } from "@biliscript/core/notes/template-defaults";
import { normalizeNoteExportTemplate } from "@biliscript/core/settings/validators";
import { encodeVideoStorageBvid } from "@biliscript/reader/shared/site";
import {
  addVideoHighlight,
  loadVideoHighlights,
  removeSubtitleIndexHighlights,
  removeVideoHighlight,
  resetHighlightMemoryStoreForTests
} from "../../apps/extension/src/notes/highlights-store.js";

function withLegacyQuotesSection(template: string): string {
  return template.replace(
    "{{#if notes}}",
    `{{#if quotes}}\n## 金句\n\n{{quotes}}\n{{/if}}\n\n{{#if notes}}`
  );
}

describe("notes/template 渲染器", () => {
  it("章节正文直接保留 Markdown（含引用原话、加粗/斜体/行内代码）并按模板导出", () => {
    const vars = buildNoteTemplateVariables({
      meta: { title: "星空摄影", bvid: "BV1desc0001" },
      overview: {
        chapters: [{
          from: 12,
          to: 90,
          title: "曝光",
          summary: [
            "缩短**快门**时间，*光圈*与`ISO`配合。",
            "",
            "> [1:05] 地球还在转。",
            "",
            "- 2024 初试：欠曝",
            "- 2025 再试：改善"
          ].join("\n")
        }]
      }
    });
    const note = renderNoteTemplate("{{chapters}}\n\n{{quotes}}", vars);
    expect(note).toContain("- `0:12` **曝光**");
    expect(note).toContain("  缩短**快门**时间，*光圈*与`ISO`配合。");
    expect(note).toContain("  > [1:05] 地球还在转。");
    expect(note).toContain("  - 2024 初试：欠曝\n  - 2025 再试：改善");
    expect(note.match(/地球还在转。/g)).toHaveLength(1);
    expect(note).not.toContain("## 金句");
  });

  it("旧自定义模板中的 {{quotes}} 与 {{#if quotes}} 渲染为空", () => {
    const vars = buildNoteTemplateVariables({
      meta: { title: "旧模板兼容", bvid: "BV1quotes001" },
      overview: {
        chapters: [{ from: 0, to: 30, title: "开场", summary: "说明背景" }]
      }
    });

    expect(renderNoteTemplate("{{quotes}}", vars)).toBe("");
    const custom = renderNoteTemplate(
      "# {{title}}\n\n{{#if quotes}}\n## 金句\n\n{{quotes}}\n{{/if}}\n\n{{chapters}}",
      vars
    );
    expect(custom).not.toContain("金句");
    expect(custom).toContain("- `0:00` **开场**：说明背景");
  });

  it("默认模板不含金句段，旧默认模板（含金句段）被识别并渲染为新默认模板", () => {
    expect(DEFAULT_NOTE_TEMPLATE).not.toContain("## 金句");
    expect(DEFAULT_NOTE_TEMPLATE).not.toContain("{{quotes}}");
    expect(DEFAULT_YOUTUBE_NOTE_TEMPLATE).not.toContain("## 金句");
    expect(DEFAULT_YOUTUBE_NOTE_TEMPLATE).not.toContain("{{quotes}}");
    expect(NOTE_TEMPLATE_VARIABLES_HELP).not.toContain("{{quotes}}");

    const vars = buildNoteTemplateVariables({
      meta: { title: "迁移检查", bvid: "BV1migrate01" },
      aiNote: "视频笔记",
      overview: {
        summary: "摘要",
        chapters: [{ from: 0, to: 30, title: "开场", summary: "说明" }]
      }
    });
    const expected = renderNoteTemplate(DEFAULT_NOTE_TEMPLATE, vars);
    for (const legacy of [
      withLegacyQuotesSection(DEFAULT_NOTE_TEMPLATE),
      withLegacyQuotesSection(LEGACY_DEFAULT_NOTE_TEMPLATE),
      withLegacyQuotesSection(DEFAULT_YOUTUBE_NOTE_TEMPLATE)
    ]) {
      expect(isDefaultNoteTemplate(legacy)).toBe(true);
      expect(normalizeNoteExportTemplate(legacy)).toBe(DEFAULT_NOTE_TEMPLATE);
      const rendered = renderNoteTemplate(legacy, vars);
      expect(rendered).toBe(expected);
      expect(rendered).not.toContain("## 金句");
    }
  });

  it("支持 {{ai_note}} 完整拼装、site/video_id 元信息与无概览时避免简介重复污染", () => {
    expect(NOTE_TEMPLATE_VARIABLES_HELP).toContain("{{ai_note}}");

    const withAiOnly = buildNoteTemplateVariables({
      meta: {
        site: "bilibili",
        title: "系统设计实战",
        bvid: "BV1ainote001",
        author: "架构师UP",
        url: "https://www.bilibili.com/video/BV1ainote001/",
        uploadDate: "2026-11-26",
        description: "视频原始简介不应在已有AI笔记且无概览时重复出现"
      },
      overview: null,
      highlights: [
        { id: "h1", text: "核心吞吐瓶颈在序列化", from: 145, source: "subtitle", subtitleIndex: 2, createdAt: 1000 }
      ],
      aiNote: "### 核心结论\n\n采用零拷贝通道将延迟压到 1ms 内 [02:25]。"
    });

    expect(withAiOnly.summary).toBe("");
    expect(withAiOnly.ai_note).toContain("采用零拷贝通道");

    const renderedWithAiOnly = renderNoteTemplate(DEFAULT_NOTE_TEMPLATE, withAiOnly);
    expect(renderedWithAiOnly).toContain('site: "bilibili"');
    expect(renderedWithAiOnly).toContain('video_id: "BV1ainote001"');
    expect(renderedWithAiOnly).toContain('bvid: "BV1ainote001"');
    expect(renderedWithAiOnly).toContain("## 视频笔记");
    expect(renderedWithAiOnly).toContain("采用零拷贝通道将延迟压到 1ms 内 [02:25]。");
    expect(renderedWithAiOnly).toContain("## 划词笔记");
    expect(renderedWithAiOnly).not.toContain("## 摘要");
    expect(renderedWithAiOnly).not.toContain("视频原始简介不应在已有AI笔记且无概览时重复出现");

    const withOverviewAndAi = buildNoteTemplateVariables({
      meta: {
        site: "youtube",
        title: "Systems Deep Dive",
        bvid: encodeVideoStorageBvid("youtube", "_a-B1234567"),
        author: "Systems Channel",
        url: "https://www.youtube.com/watch?v=_a-B1234567",
        uploadDate: "2026-11-26",
        description: "Raw description"
      },
      overview: {
        summary: "概览提炼摘要",
        chapters: [{ from: 0, to: 95, title: "Architecture", summary: "Overview" }]
      },
      aiNote: "详细视频笔记正文 [01:35]。"
    });

    expect(withOverviewAndAi.summary).toBe("概览提炼摘要");
    const renderedBoth = renderNoteTemplate(DEFAULT_NOTE_TEMPLATE, withOverviewAndAi);
    expect(renderedBoth).toContain('site: "youtube"');
    expect(renderedBoth).toContain('videoId: "_a-B1234567"');
    expect(renderedBoth).not.toContain("video_id:");
    expect(renderedBoth).not.toContain("bvid:");
    expect(renderedBoth).not.toContain("yt~");
    expect(renderedBoth).toContain("## 摘要\n\n概览提炼摘要");
    expect(renderedBoth).toContain("## 视频笔记\n\n详细视频笔记正文 [01:35]。");
    expect(renderedBoth).toContain("## 章节");
    expect(renderedBoth).not.toContain("## 金句");
    expect(renderedBoth).not.toContain("Latency matters most.");

    const withoutAiFallback = buildNoteTemplateVariables({
      meta: {
        title: "无AI笔记回退简介",
        bvid: "BV1desc0001",
        description: "保留原始简介兜底"
      },
      overview: null
    });
    expect(withoutAiFallback.summary).toBe("保留原始简介兜底");
    expect(withoutAiFallback.ai_note).toBe("");
    const renderedWithoutAi = renderNoteTemplate(DEFAULT_NOTE_TEMPLATE, withoutAiFallback);
    expect(renderedWithoutAi).toContain("## 摘要\n\n保留原始简介兜底");
    expect(renderedWithoutAi).not.toContain("## 视频笔记");

    const migratedLegacy = renderNoteTemplate(LEGACY_DEFAULT_NOTE_TEMPLATE, withAiOnly);
    expect(migratedLegacy).toContain("## 视频笔记");
    expect(normalizeNoteExportTemplate(LEGACY_DEFAULT_NOTE_TEMPLATE)).toBe(DEFAULT_NOTE_TEMPLATE);
  });
});

describe("linkifyNoteTimestamps 与 buildNoteTimestampDeepLink 双站时间戳深链", () => {
  it("构造 B 站单 P / 多 P 与 YouTube 原始 11 位 ID 深链", () => {
    expect(
      buildNoteTimestampDeepLink(145, {
        site: "bilibili",
        pageUrl: "https://www.bilibili.com/video/BV1test00001/",
        bvid: "BV1test00001"
      })
    ).toBe("https://www.bilibili.com/video/BV1test00001/?t=145");

    expect(
      buildNoteTimestampDeepLink(145, {
        site: "bilibili",
        pageUrl: "https://www.bilibili.com/video/BV1test00001/?p=3&spm_id_from=333",
        bvid: "BV1test00001"
      })
    ).toBe("https://www.bilibili.com/video/BV1test00001/?p=3&t=145");

    expect(
      buildNoteTimestampDeepLink(95, {
        site: "youtube",
        pageUrl: "https://www.youtube.com/watch?v=_a-B1234567&t=10s",
        videoId: encodeVideoStorageBvid("youtube", "_a-B1234567")
      })
    ).toBe("https://www.youtube.com/watch?v=_a-B1234567&t=95s");

    expect(
      buildNoteTimestampDeepLink(125, {
        site: "bilibili",
        pageUrl: "https://www.bilibili.com/bangumi/play/ss28281",
        bvid: "pgc~229832"
      })
    ).toBe("https://www.bilibili.com/bangumi/play/ep229832?t=125");

    expect(
      buildNoteTimestampDeepLink(300, {
        site: "bilibili",
        pageUrl: "https://www.bilibili.com/cheese/play/ep10086",
        bvid: "cheese~10086"
      })
    ).toBe("https://www.bilibili.com/cheese/play/ep10086?t=300");
  });

  it("重写正文 [MM:SS] / [HH:MM:SS] 与行首章节/金句/划词时间戳，并严格免疫代码块、图片与已有链接", () => {
    const biliCtx = {
      site: "bilibili" as const,
      pageUrl: "https://www.bilibili.com/video/BV1multi0001/?p=3",
      bvid: "BV1multi0001"
    };
    const input = [
      "---",
      'title: "回放 [02:25]"',
      "---",
      "",
      "关键转折出现在 [02:25]，长视频节点在 [01:02:03]，非法时间 [99:99] 不转换。",
      "",
      "- `02:25` **分节标题**：总结内容",
      "> `01:02:03` 一句金句",
      "- `0:45` 划词批注",
      "",
      "内联代码 `const t = \"[02:25]\"` 与 `foo 02:25` 以及 `[02:25]` 保持原样。",
      "已有链接 [02:25](https://www.bilibili.com/video/BV1multi0001/?p=3&t=145) 不重复包裹。",
      "图片语法 ![架构图 [02:25]](data:image/webp;base64,AAAA) 保持原样。",
      "```ts",
      "const marker = '[02:25]';",
      "```",
      "~~~md",
      "- `02:25` fenced tilde block",
      "~~~"
    ].join("\n");

    const linked = linkifyNoteTimestamps(input, biliCtx);
    expect(linked).toContain('title: "回放 [02:25]"');
    expect(linked).toContain(
      "关键转折出现在 [02:25](https://www.bilibili.com/video/BV1multi0001/?p=3&t=145)，长视频节点在 [01:02:03](https://www.bilibili.com/video/BV1multi0001/?p=3&t=3723)，非法时间 [99:99] 不转换。"
    );
    expect(linked).toContain("- [02:25](https://www.bilibili.com/video/BV1multi0001/?p=3&t=145) **分节标题**：总结内容");
    expect(linked).toContain("> [01:02:03](https://www.bilibili.com/video/BV1multi0001/?p=3&t=3723) 一句金句");
    expect(linked).toContain("- [0:45](https://www.bilibili.com/video/BV1multi0001/?p=3&t=45) 划词批注");
    expect(linked).toContain("内联代码 `const t = \"[02:25]\"` 与 `foo 02:25` 以及 `[02:25]` 保持原样。");
    expect(linked).toContain("已有链接 [02:25](https://www.bilibili.com/video/BV1multi0001/?p=3&t=145) 不重复包裹。");
    expect(linked).toContain("图片语法 ![架构图 [02:25]](data:image/webp;base64,AAAA) 保持原样。");
    expect(linked).toContain("const marker = '[02:25]';");
    expect(linked).toContain("- `02:25` fenced tilde block");
    expect(linkifyNoteTimestamps(linked, biliCtx)).toBe(linked);
  });

  it("YouTube 含 _ 与 - 的视频 ID 正确生成 &t=<seconds>s 深链并保持幂等", () => {
    const ytCtx = {
      site: "youtube" as const,
      pageUrl: "https://www.youtube.com/watch?v=_a-B1234567",
      videoId: "_a-B1234567"
    };
    const input = "核心推导见 [01:35]，复盘见 [01:02:03]。";
    const linked = linkifyNoteTimestamps(input, ytCtx);
    expect(linked).toBe(
      "核心推导见 [01:35](https://www.youtube.com/watch?v=_a-B1234567&t=95s)，复盘见 [01:02:03](https://www.youtube.com/watch?v=_a-B1234567&t=3723s)。"
    );
    expect(linkifyNoteTimestamps(linked, ytCtx)).toBe(linked);
  });
});

describe("buildObsidianUri", () => {
  it("编码超限时自动回退到 clipboard=true 模式防协议截断", () => {
    const longContent = "这是一段很长的笔记内容。".repeat(400);
    const res = buildObsidianUri({
      vault: "Knowledge",
      fileName: "长笔记",
      content: longContent,
      maxUriLength: 500
    });
    expect(res.usedClipboardFallback).toBe(true);
    expect(res.uri).toContain("obsidian://new?vault=Knowledge&name=");
    expect(res.uri).toContain("clipboard=true");
    expect(res.uri).not.toContain("content=");
  });
});

describe("highlights-store 高亮笔记持久化", () => {
  beforeEach(() => {
    resetHighlightMemoryStoreForTests();
  });

  it("支持按视频追加、同句去重、按 id 与按 subtitleIndex 移除", async () => {
    const first = await addVideoHighlight("BV1hl001", {
      text: "第一条高亮",
      from: 42,
      source: "subtitle",
      subtitleIndex: 3
    });
    expect(first.added).toBe(true);
    expect(first.items).toHaveLength(1);

    const dup = await addVideoHighlight("BV1hl001", {
      text: "第一条高亮",
      from: 42.1,
      source: "subtitle",
      subtitleIndex: 3
    });
    expect(dup.added).toBe(false);
    expect(dup.items).toHaveLength(1);

    const second = await addVideoHighlight("BV1hl001", {
      text: "简介里的重点",
      from: null,
      source: "overview"
    });
    expect(second.added).toBe(true);
    expect(await loadVideoHighlights("BV1hl001")).toHaveLength(2);

    const removedSub = await removeSubtitleIndexHighlights("BV1hl001", 3);
    expect(removedSub.removedCount).toBe(1);
    expect(removedSub.items).toHaveLength(1);
    expect(removedSub.items[0].source).toBe("overview");

    const removedById = await removeVideoHighlight("BV1hl001", second.item!.id);
    expect(removedById.removed).toBe(true);
    expect(await loadVideoHighlights("BV1hl001")).toHaveLength(0);
  });

  it("includeTimestampInBody=false 时，笔记模板完整字幕变量 {{subtitles}} 仍固定保留时间戳", () => {
    const vars = buildNoteTemplateVariables({
      meta: {
        site: "bilibili",
        title: "时间戳收口验证",
        bvid: "BV1ts000001",
        chapters: [{ title: "开场", from: 0, to: 15 }]
      },
      body: [
        { from: 0, to: 5, content: "第一句" },
        { from: 10, to: 15, content: "第二句" }
      ],
      settings: {
        includeTimestampInBody: false,
        bilingualDisplayOrder: "translation-first"
      },
      secondaryFor: (item) => (item.from === 0 ? "First line" : null)
    });

    expect(vars.subtitles).toContain("### 开场 `0:00`");
    expect(vars.subtitles).toContain("`0:00` First line\n  第一句");
    expect(vars.subtitles).toContain("`0:10` 第二句");
  });
});
