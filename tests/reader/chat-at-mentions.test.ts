import { describe, expect, it, vi } from "vitest";
import {
  buildMentionInjectedOutgoingPrompt,
  collectAtMentionCandidates,
  detectActiveAtMentionQuery,
  filterAtMentionItems,
  type AtMentionItem
} from "../../extension/chat/at-mentions.js";
import { createChatAtMentionsUi } from "../../extension/reader/chat-at-mentions-ui.js";
import { createChatSlashSkillsUi } from "../../extension/reader/chat-slash-skills-ui.js";
import { buildMessages } from "../../extension/ai/context.js";
import { encodeVideoStorageBvid, YOUTUBE_UNIT_CID } from "../../extension/shared/site.js";
import { parseConversationId, parseVideoKey } from "../../extension/shared/brand.js";

function dispatchKey(el: HTMLElement, key: string): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  el.dispatchEvent(event);
  return event;
}

describe("@ 引用查询检测、四类资产收集与静态 system 前缀保活", () => {
  it("仅在合法触发边界识别 @ 查询，忽略邮箱且不与行首 /slash 冲突", () => {
    expect(detectActiveAtMentionQuery("@rust", 5)).toEqual({ query: "rust", triggerStart: 0, triggerEnd: 5 });
    expect(detectActiveAtMentionQuery("对比 @P2 和当前", 6)).toEqual({ query: "P2", triggerStart: 3, triggerEnd: 6 });
    expect(detectActiveAtMentionQuery("email@example.com", 10)).toBeNull();
    expect(detectActiveAtMentionQuery("/note", 5)).toBeNull();
    expect(detectActiveAtMentionQuery("/critique @批注", 13)).toEqual({
      query: "批注",
      triggerStart: 10,
      triggerEnd: 13
    });
  });

  it("收集四类资产（历史缓存视频、高亮批注、已开标签页、B站分P）并排除当前主视频", async () => {
    const ytBvid = encodeVideoStorageBvid("youtube", "ytVid123456");
    const items = await collectAtMentionCandidates({
      currentSite: "bilibili",
      currentBvid: "BV1curr123456",
      currentCid: "1001",
      currentPageIndex: 1,
      listPageRecords: async () => [
        {
          id: "BV1curr123456:1001",
          bvid: "BV1curr123456",
          cid: "1001",
          rawTracks: { r: { trackKey: "r", items: [{ from: 0, to: 1, content: "curr" }], updatedAt: 10 } },
          segmentedTracks: {},
          translatedTracks: {},
          estimatedBytes: 100,
          createdAt: 10,
          updatedAt: 10,
          lastUsed: 10
        },
        {
          id: "BV1hist123456:2002",
          bvid: "BV1hist123456",
          cid: "2002",
          rawTracks: { r: { trackKey: "r", items: [{ from: 0, to: 1, content: "hist" }], updatedAt: 20 } },
          segmentedTracks: {},
          translatedTracks: {},
          estimatedBytes: 100,
          createdAt: 20,
          updatedAt: 20,
          lastUsed: 20
        }
      ],
      listConversationMetas: async () => [
        {
          id: parseConversationId("conv_hist")!,
          kind: "chat",
          title: "历史数据库原理课",
          contextKey: "bilibili:BV1hist123456:2002",
          contextTitle: "历史数据库原理课",
          contextUrl: "https://www.bilibili.com/video/BV1hist123456",
          isVideoContext: true,
          site: "bilibili",
          bvid: "BV1hist123456",
          cid: "2002",
          contextRef: {},
          messageCount: 1,
          recordCount: 1,
          hasImages: false,
          createdAt: 20,
          updatedAt: 20
        }
      ],
      listNoteHighlights: async () => [
        {
          videoKey: parseVideoKey("BV1hist123456")!,
          site: "bilibili",
          bvid: "BV1hist123456",
          updatedAt: 30,
          items: [{ id: "h1", text: "MVCC 通过快照读避免锁竞争", from: 42, source: "subtitle", createdAt: 30 }]
        }
      ],
      listOpenTabs: async () => [
        {
          site: "youtube",
          tabId: 77,
          bvid: ytBvid,
          cid: YOUTUBE_UNIT_CID,
          title: "Open YouTube Talk",
          currentTime: 10,
          duration: 300,
          subtitlesReady: true
        }
      ],
      listCurrentBiliParts: async () => [
        { cid: "1001", page: 1, part: "导论", duration: 120 },
        { cid: "1002", page: 2, part: "索引结构", duration: 240 }
      ]
    });

    expect(items.some((i) => i.category === "cached-video" && i.label === "历史数据库原理课")).toBe(true);
    expect(items.some((i) => i.id === "cached:BV1curr123456:1001")).toBe(false);
    expect(items.some((i) => i.category === "highlights" && i.id === "highlights:all")).toBe(true);
    expect(items.some((i) => i.category === "open-tab" && i.target === "tab:77")).toBe(true);
    expect(items.some((i) => i.category === "bili-part" && i.label.includes("P2 索引结构"))).toBe(true);
    expect(filterAtMentionItems(items, "索引")[0]?.category).toBe("bili-part");
  });

  it("引用胶囊仅注入当轮外发 user 消息，保持顶层静态 system 缓存逐字节不变", () => {
    const baseContext = {
      site: "bilibili" as const,
      title: "当前主视频",
      author: "主UP",
      uploadDate: "2026-01-01",
      subtitleBody: [{ from: 0, to: 5, content: "主视频第一句。" }]
    };
    const mention: AtMentionItem = {
      id: "cached:BV1hist123456:2002",
      category: "cached-video",
      categoryLabel: "历史视频",
      label: "历史数据库原理课",
      target: "BV1hist123456:2002",
      site: "bilibili",
      url: "https://www.bilibili.com/video/BV1hist123456",
      summary: "历史视频摘要",
      searchText: "历史数据库原理课"
    };

    const withoutMention = buildMessages({ context: baseContext, userPrompt: "请对比两者观点" });
    const withMention = buildMessages({
      context: baseContext,
      userPrompt: buildMentionInjectedOutgoingPrompt("请对比两者观点", [mention])
    });

    expect(withMention[0]).toEqual(withoutMention[0]);
    expect(withMention[1]?.role).toBe("user");
    expect(withMention[1]?.content).toContain("<referenced_assets>");
    expect(withMention[1]?.content).toContain("BV1hist123456:2002");
    expect(withMention[1]?.content).toContain("请对比两者观点");
  });
});

describe("@ 引用浮层与 /slash 技能菜单共存交互", () => {
  it("支持键盘选择挂载胶囊、与 /slash 互斥展开、且空输入 Backspace 优先移除 @ 胶囊", async () => {
    document.body.innerHTML = `
      <div class="chat-input-card">
        <div id="slash-menu" role="listbox" hidden></div>
        <div id="mention-menu" role="listbox" hidden></div>
        <div id="skill-bar" hidden></div>
        <div id="mention-bar" hidden></div>
        <textarea id="chat-input"></textarea>
      </div>
    `;
    const input = document.getElementById("chat-input") as HTMLTextAreaElement;
    const slashMenu = document.getElementById("slash-menu") as HTMLElement;
    const mentionMenu = document.getElementById("mention-menu") as HTMLElement;
    const skillBar = document.getElementById("skill-bar") as HTMLElement;
    const mentionBar = document.getElementById("mention-bar") as HTMLElement;

    const sampleCandidates: AtMentionItem[] = [
      {
        id: "tab:12",
        category: "open-tab",
        categoryLabel: "已开标签页",
        label: "并发模型实战",
        target: "tab:12",
        searchText: "并发模型实战 tab:12"
      },
      {
        id: "highlights:all",
        category: "highlights",
        categoryLabel: "高亮批注",
        label: "全量高亮批注（3 条）",
        target: "highlights:all",
        searchText: "全量高亮批注 批注"
      }
    ];

    let mentionsUi!: ReturnType<typeof createChatAtMentionsUi>;
    const slashUi = createChatSlashSkillsUi({
      input,
      menu: slashMenu,
      skillBar,
      onMenuOpen: () => mentionsUi.closeMenu()
    });
    mentionsUi = createChatAtMentionsUi({
      input,
      menu: mentionMenu,
      mentionBar,
      loadCandidates: vi.fn(async () => sampleCandidates),
      onMenuOpen: () => slashUi.closeMenu()
    });

    slashUi.bind();
    mentionsUi.bind();
    input.addEventListener("keydown", (event) => {
      if (mentionsUi.isMenuOpen()) {
        mentionsUi.handleInputKeyDown(event);
        return;
      }
      if (slashUi.isMenuOpen()) {
        slashUi.handleInputKeyDown(event);
        return;
      }
      if (!mentionsUi.handleInputKeyDown(event)) {
        slashUi.handleInputKeyDown(event);
      }
    });

    input.value = "/note";
    input.setSelectionRange(5, 5);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(slashUi.isMenuOpen()).toBe(true);
    expect(mentionsUi.isMenuOpen()).toBe(false);
    dispatchKey(input, "Enter");
    expect(slashUi.hasAttachedSkill()).toBe(true);
    expect(input.value).toBe("");

    input.value = "@并发";
    input.setSelectionRange(3, 3);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();

    expect(mentionsUi.isMenuOpen()).toBe(true);
    expect(slashUi.isMenuOpen()).toBe(false);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-controls")).toBe("mention-menu");
    expect(mentionMenu.querySelectorAll('[role="option"]')).toHaveLength(1);

    dispatchKey(input, "Enter");
    expect(mentionsUi.isMenuOpen()).toBe(false);
    expect(mentionsUi.getAttachedMentions().map((m) => m.id)).toEqual(["tab:12"]);
    expect(mentionBar.hidden).toBe(false);
    expect(input.value).toBe("");
    expect(slashUi.hasAttachedSkill()).toBe(true);

    input.setSelectionRange(0, 0);
    dispatchKey(input, "Backspace");
    expect(mentionsUi.hasAttachedMentions()).toBe(false);
    expect(slashUi.hasAttachedSkill()).toBe(true);

    dispatchKey(input, "Backspace");
    expect(slashUi.hasAttachedSkill()).toBe(false);
  });
});
