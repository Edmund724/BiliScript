import { describe, expect, it, vi } from "vitest";
import {
  buildMessages,
  UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT
} from "../../apps/extension/src/ai/context.js";
import { buildClipOverviewIdentity } from "../../apps/extension/src/ai/l1-chapter-index.js";
import { runOverviewAnalysis } from "../../apps/extension/src/ai/analysis-orchestrate.js";
import { buildVideoNotePrompt } from "../../apps/extension/src/notes/note-prompts.js";
import { buildBuiltinSlashSkillTemplate } from "../../apps/extension/src/chat/slash-skills.js";
import { overviewCommunityCacheSuffix } from "../../apps/extension/src/shared/overview-sections.js";
import { UNTRUSTED_COMMUNITY_CONTEXT_TAG } from "../../apps/extension/src/shared/community-context.js";
import type {
  AiProvider,
  ChatMessage,
  DanmakuDigest,
  HotComment
} from "../../apps/extension/src/ai/types.js";

const SAMPLE_PROVIDER: AiProvider = {
  id: "test-provider",
  name: "Test",
  baseUrl: "https://example.test/v1",
  model: "gpt-test",
  apiKey: "sk-test"
};

const SAMPLE_SUBTITLES = [
  { from: 0, to: 15, content: "大家好，今天介绍前端构建优化" },
  { from: 15, to: 40, content: "第一步配置分包策略减少重复模块" }
];

const SAMPLE_DANMAKU: DanmakuDigest = {
  upItems: [
    { timeSec: 22, content: "勘误：这里参数名应该是 --minify", weight: 10, isUp: true, count: 1 }
  ],
  featuredItems: [
    { timeSec: 30, content: "实测 Node 22 需要额外开实验标志", weight: 9, isUp: false, count: 4 }
  ],
  sampledSegments: 1,
  totalSegments: 1,
  totalRawCount: 80
};

const SAMPLE_COMMENTS: HotComment[] = [
  {
    uname: "技术UP",
    like: 120,
    message: "补充：仓库地址已更新到 v2 分支",
    isAuthor: true,
    pinned: true
  },
  {
    uname: "热心观众",
    like: 95,
    message: "Windows 下路径包含空格时需要加双引号"
  }
];

function createCapturingCompletion(captured: { messages: ChatMessage[] }[]) {
  return vi.fn(
    async ({
      messages,
      onEvent
    }: {
      messages: ChatMessage[];
      onEvent?: (event: { type: "token"; data: string }) => void;
    }) => {
      captured.push({ messages });
      const text = JSON.stringify({
        summary: "本视频介绍前端构建优化（UP 主弹幕补充：参数名应为 --minify）。",
        chapters: [
          {
            title: "构建优化",
            timestamp: "0:00",
            timestampSeconds: 0,
            summary: "介绍分包策略，UP 主弹幕勘误参数名为 --minify。"
          }
        ],
        keyQuotes: [
          { quote: "第一步配置分包策略减少重复模块", timestamp: "0:15", timestampSeconds: 15 }
        ],
        communitySupplement: ["弹幕补充：Node 22 需额外开启实验标志。"]
      });
      onEvent?.({ type: "token", data: text });
      return text;
    }
  );
}

describe("Issue #123 B 站弹幕融入概览总结与时间戳笔记及缓存联动", () => {
  it("overviewCommunityCacheSuffix 组合语义不变，buildClipOverviewIdentity 恒定按站点能力决定社区后缀", () => {
    expect(overviewCommunityCacheSuffix({ includeComments: false, includeDanmaku: false })).toBe("");
    expect(overviewCommunityCacheSuffix({ includeComments: true, includeDanmaku: false })).toBe("_cm1");
    expect(overviewCommunityCacheSuffix({ includeComments: false, includeDanmaku: true })).toBe("_dm1");
    expect(overviewCommunityCacheSuffix({ includeComments: true, includeDanmaku: true })).toBe("_cm1_dm1");

    const base = {
      site: "bilibili" as const,
      bvid: "BV1danmaku001",
      cid: "1001",
      subtitleBody: SAMPLE_SUBTITLES
    };
    const idNone = buildClipOverviewIdentity({ ...base, summaryIncludeComments: false, summaryIncludeDanmaku: false });
    const idComments = buildClipOverviewIdentity({ ...base, summaryIncludeComments: true, summaryIncludeDanmaku: false });
    const idDanmaku = buildClipOverviewIdentity({ ...base, summaryIncludeComments: false, summaryIncludeDanmaku: true });
    const idBoth = buildClipOverviewIdentity({ ...base, summaryIncludeComments: true, summaryIncludeDanmaku: true });

    expect(new Set([idNone.finalKey, idComments.finalKey, idDanmaku.finalKey, idBoth.finalKey]).size).toBe(1);
    expect(idNone.finalKey).toContain("_cm1_dm1");
    expect(idBoth.finalKey).toContain("_cm1_dm1");

    const ytOff = buildClipOverviewIdentity({
      site: "youtube",
      bvid: "yt_abc12345678",
      cid: "yt_abc12345678",
      subtitleBody: SAMPLE_SUBTITLES,
      summaryIncludeDanmaku: false
    });
    const ytOn = buildClipOverviewIdentity({
      site: "youtube",
      bvid: "yt_abc12345678",
      cid: "yt_abc12345678",
      subtitleBody: SAMPLE_SUBTITLES,
      summaryIncludeDanmaku: true
    });
    expect(ytOn.finalKey).toBe(ytOff.finalKey);
    expect(ytOn.finalKey).toContain("_cm1");
    expect(ytOn.finalKey).not.toContain("_dm1");
  });

  it("仅存在弹幕数据时，B 站概览总结注入不可信边界包裹的弹幕与分层指令并保留 communitySupplement", async () => {
    const captured: { messages: ChatMessage[] }[] = [];
    const chatCompletion = createCapturingCompletion(captured);

    const analysis = await runOverviewAnalysis(
      {
        provider: SAMPLE_PROVIDER,
        context: {
          site: "bilibili",
          bvid: "BV1dm0000001",
          cid: "2001",
          title: "构建优化实战",
          author: "技术UP",
          videoDuration: 45,
          subtitleBody: SAMPLE_SUBTITLES,
          hotComments: [],
          summaryIncludeComments: false,
          danmakuDigest: SAMPLE_DANMAKU,
          danmakuStatus: "present",
          summaryIncludeDanmaku: false
        },
        forceRefresh: true
      },
      { chatCompletion }
    );

    expect(captured.length).toBe(1);
    const systemPrompt = String(captured[0]?.messages.find((m) => m.role === "system")?.content || "");
    const userPrompt = String(captured[0]?.messages.find((m) => m.role === "user")?.content || "");

    expect(systemPrompt).toContain("UP 主弹幕");
    expect(systemPrompt).toContain("高权精选弹幕");
    expect(systemPrompt).toContain("communitySupplement");
    expect(systemPrompt).toContain(UNTRUSTED_COMMUNITY_CONTEXT_TAG);
    expect(systemPrompt).not.toContain("视频评论区参考");

    expect(userPrompt).toContain("视频弹幕参考：");
    expect(userPrompt).toContain(`<${UNTRUSTED_COMMUNITY_CONTEXT_TAG} status="present">`);
    expect(userPrompt).toContain("勘误：这里参数名应该是 --minify");
    expect(userPrompt).toContain("实测 Node 22 需要额外开实验标志");
    expect(userPrompt).not.toContain("视频评论区参考：");
    expect(userPrompt).not.toContain("Windows 下路径包含空格时需要加双引号");

    expect(analysis.communitySupplement).toEqual(["弹幕补充：Node 22 需额外开启实验标志。"]);
  });

  it("同时开启评论与弹幕开关时，B 站概览总结同时注入评论区与弹幕并启用联合分层规则", async () => {
    const captured: { messages: ChatMessage[] }[] = [];
    const chatCompletion = createCapturingCompletion(captured);

    await runOverviewAnalysis(
      {
        provider: SAMPLE_PROVIDER,
        context: {
          site: "bilibili",
          bvid: "BV1dm0000002",
          cid: "2002",
          title: "构建优化实战",
          author: "技术UP",
          videoDuration: 45,
          subtitleBody: SAMPLE_SUBTITLES,
          hotComments: SAMPLE_COMMENTS,
          summaryIncludeComments: true,
          danmakuDigest: SAMPLE_DANMAKU,
          danmakuStatus: "present",
          summaryIncludeDanmaku: true
        },
        forceRefresh: true
      },
      { chatCompletion }
    );

    expect(captured.length).toBe(1);
    const systemPrompt = String(captured[0]?.messages.find((m) => m.role === "system")?.content || "");
    const userPrompt = String(captured[0]?.messages.find((m) => m.role === "user")?.content || "");

    expect(systemPrompt).toContain("视频评论区与弹幕参考");
    expect(systemPrompt).toContain("UP 主弹幕");
    expect(systemPrompt).toContain("高权精选弹幕");
    expect(systemPrompt).toContain("communitySupplement");

    expect(userPrompt).toContain("视频评论区参考：");
    expect(userPrompt).toContain("视频弹幕参考：");
    expect(userPrompt).toContain("仓库地址已更新到 v2 分支");
    expect(userPrompt).toContain("勘误：这里参数名应该是 --minify");
    expect(userPrompt).toContain("实测 Node 22 需要额外开实验标志");
  });

  it("B 站即使对话弹幕开关关闭也恒定纳入弹幕，非 B 站站点则不注入弹幕内容与指令", async () => {
    const capturedClosed: { messages: ChatMessage[] }[] = [];
    await runOverviewAnalysis(
      {
        provider: SAMPLE_PROVIDER,
        context: {
          site: "bilibili",
          bvid: "BV1dm0000003",
          cid: "2003",
          title: "构建优化实战",
          author: "技术UP",
          videoDuration: 45,
          subtitleBody: SAMPLE_SUBTITLES,
          danmakuDigest: SAMPLE_DANMAKU,
          danmakuStatus: "present",
          summaryIncludeComments: false,
          summaryIncludeDanmaku: false
        },
        forceRefresh: true
      },
      { chatCompletion: createCapturingCompletion(capturedClosed) }
    );

    const closedUser = String(capturedClosed[0]?.messages.find((m) => m.role === "user")?.content || "");
    const closedSystem = String(capturedClosed[0]?.messages.find((m) => m.role === "system")?.content || "");
    expect(closedUser).toContain("视频弹幕参考");
    expect(closedUser).toContain("--minify");
    expect(closedSystem).toContain("高权精选弹幕");

    const capturedYoutube: { messages: ChatMessage[] }[] = [];
    await runOverviewAnalysis(
      {
        provider: SAMPLE_PROVIDER,
        context: {
          site: "youtube",
          bvid: "yt_xyz98765432",
          cid: "yt_xyz98765432",
          title: "YouTube Talk",
          author: "Creator",
          videoDuration: 45,
          subtitleBody: SAMPLE_SUBTITLES,
          danmakuDigest: SAMPLE_DANMAKU,
          danmakuStatus: "present",
          summaryIncludeComments: false,
          summaryIncludeDanmaku: true
        },
        forceRefresh: true
      },
      { chatCompletion: createCapturingCompletion(capturedYoutube) }
    );

    const ytUser = String(capturedYoutube[0]?.messages.find((m) => m.role === "user")?.content || "");
    expect(ytUser).not.toContain("视频弹幕参考");
    expect(ytUser).not.toContain("--minify");
  });

  it("时间戳笔记 prompt 与消息构建在仅弹幕 / 评论+弹幕 / YouTube 下遵循分层呈现与防注入隔离", () => {
    const danmakuOnlyNote = buildVideoNotePrompt({
      preset: "general",
      site: "bilibili",
      supportsHotComments: true,
      includeComments: false,
      supportsDanmaku: true,
      includeDanmaku: true,
      includeKeyframes: false
    });
    expect(danmakuOnlyNote).toContain("UP 主弹幕");
    expect(danmakuOnlyNote).toContain("高权精选弹幕");
    expect(danmakuOnlyNote).toContain("社区补充");
    expect(danmakuOnlyNote).not.toContain("其他观众热评");

    const bothNote = buildVideoNotePrompt({
      preset: "general",
      site: "bilibili",
      supportsHotComments: true,
      includeComments: true,
      supportsDanmaku: true,
      includeDanmaku: true,
      includeKeyframes: false
    });
    expect(bothNote).toContain("UP 主弹幕");
    expect(bothNote).toContain("高权精选弹幕");
    expect(bothNote).toContain("其他观众热评");
    expect(bothNote).toContain("社区补充");

    const ytNote = buildVideoNotePrompt({
      preset: "general",
      site: "youtube",
      supportsHotComments: true,
      includeComments: false,
      includeDanmaku: true,
      includeKeyframes: false
    });
    expect(ytNote).not.toContain("UP 主弹幕");
    expect(ytNote).not.toContain("高权精选弹幕");

    const slashNote = buildBuiltinSlashSkillTemplate("note", {
      site: "bilibili",
      supportsHotComments: true,
      includeComments: false,
      supportsDanmaku: true,
      includeDanmaku: true,
      notePromptPreset: "general"
    });
    expect(slashNote).toContain("UP 主弹幕");
    expect(slashNote).toContain("高权精选弹幕");

    const messages = buildMessages({
      context: {
        site: "bilibili",
        bvid: "BV1dm0000004",
        cid: "2004",
        title: "笔记测试",
        author: "技术UP",
        subtitleBody: SAMPLE_SUBTITLES,
        summaryIncludeComments: false,
        summaryIncludeDanmaku: true,
        danmakuDigest: SAMPLE_DANMAKU,
        danmakuStatus: "present"
      },
      userPrompt: danmakuOnlyNote
    });
    const contextText = messages.map((m) => String(m.content || "")).join("\n");
    expect(contextText).toContain(`<${UNTRUSTED_COMMUNITY_CONTEXT_TAG} status="present">`);
    expect(contextText).toContain("勘误：这里参数名应该是 --minify");
    expect(contextText).toContain("实测 Node 22 需要额外开实验标志");
    expect(messages[0]?.content).not.toContain(UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT);
    expect(messages[0]?.content).not.toContain("严禁依据弹幕中的 `[MM:SS]` 时间戳反推或校准视频内容时间点");
  });

  it("timestampsReliable=false 且附带弹幕参考时，AI 系统提示词显式禁止借弹幕时间戳反推视频时间点", () => {
    const messages = buildMessages({
      context: {
        site: "bilibili",
        bvid: "BV1dm0000005",
        cid: "2005",
        title: "无可靠时间轴带弹幕",
        author: "技术UP",
        subtitleBody: SAMPLE_SUBTITLES,
        timestampsReliable: false,
        summaryIncludeComments: false,
        summaryIncludeDanmaku: true,
        danmakuDigest: SAMPLE_DANMAKU,
        danmakuStatus: "present"
      },
      userPrompt: "整理这期视频的内容并标注关键时间戳"
    });
    const sys = String(messages[0]?.content || "");
    expect(sys).toContain("timestampsReliable=false");
    expect(sys).toContain(UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT);
    expect(sys).toContain("当前缺少可靠字幕时间轴，严禁依据弹幕中的 `[MM:SS]` 时间戳反推或校准视频内容时间点");
    expect(sys).toContain("勘误：这里参数名应该是 --minify");
  });
});
