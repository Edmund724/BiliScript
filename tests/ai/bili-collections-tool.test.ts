import { describe, expect, it, vi } from "vitest";
import {
  createReadBiliCollectionsToolDescriptor,
  formatCollectionsResultForTool,
  MAX_READ_BILI_COLLECTIONS_CALLS_PER_TURN,
  READ_BILI_COLLECTIONS_TOOL_NAME
} from "../../apps/extension/src/ai/bili-collections-tool.js";
import { runToolLoop, type ToolStatusPayload } from "../../apps/extension/src/ai/tool-loop.js";

function createCollectionsTransport() {
  return async (url: string) => {
    if (url.includes("/x/web-interface/nav")) {
      return { code: 0, data: { isLogin: true, mid: 778899, uname: "文摘观众" } };
    }
    if (url.includes("/x/v2/history/toview/web")) {
      return {
        code: 0,
        data: {
          count: 2,
          list: [
            {
              aid: 101,
              bvid: "BV1graphics01",
              title: "实时全局光照核心原理",
              owner: { mid: 11, name: "图形学讲堂" },
              duration: 920,
              videos: 2,
              pubdate: 1735000000,
              add_at: 1735100000,
              progress: 90,
              desc: "讲解辐射度与光线追踪",
              state: 0
            },
            {
              aid: 102,
              bvid: "BV1dead00002",
              title: "已失效视频",
              owner: { mid: 12, name: "某UP" },
              duration: 0,
              videos: 1,
              pubdate: 1730000000,
              add_at: 1731000000,
              progress: 0,
              desc: "",
              state: -1
            }
          ]
        }
      };
    }
    throw new Error(`Unexpected url: ${url}`);
  };
}

describe("文摘面板对话 read_bili_collections 工具循环（#71）", () => {
  it("免审批自动执行、派发流式状态胶囊，并支持单轮最多 4 次上限拦截", async () => {
    const descriptor = createReadBiliCollectionsToolDescriptor({
      transport: createCollectionsTransport()
    });
    expect(descriptor.requiresApproval).toBe(false);

    const statusEvents: ToolStatusPayload[] = [];
    const toolTurnMessages: Array<{ role?: string; content?: unknown }> = [];
    const approvalSpy = vi.fn();
    let hop = 0;

    const fetchMock = vi.fn(async () => {
      hop += 1;
      if (hop <= 5) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: `call-${hop}`,
                      type: "function",
                      function: {
                        name: READ_BILI_COLLECTIONS_TOOL_NAME,
                        arguments: JSON.stringify({ source: "watchlater", keyword: "光照" })
                      }
                    }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "已为你找到实时全局光照核心原理（BV1graphics01）。"
              },
              finish_reason: "stop"
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      const finalText = await runToolLoop({
        requestProfile: {
          provider: {
            protocol: "openai",
            baseUrl: "https://api.example.com/v1",
            apiKey: "sk-test",
            model: "gpt-4o-mini"
          },
          stream: false,
          includeWebSearchTool: false,
          hasThirdPartyWebSearch: false
        },
        messages: [
          { role: "system", content: "系统提示词" },
          { role: "user", content: "查一下我稍后再看里的光照视频" }
        ],
        maxToolCalls: 6,
        executeSearch: async () => ({ results: [], platform: "none" }),
        extraTools: [descriptor],
        requestApproval: approvalSpy,
        onToolStatus: (payload) => statusEvents.push(payload),
        onToolTurn: (msgs) => toolTurnMessages.push(...(msgs as Array<{ role?: string; content?: unknown }>))
      });

      expect(finalText).toContain("BV1graphics01");
      expect(approvalSpy).not.toHaveBeenCalled();

      const searchingEvents = statusEvents.filter((e) => e.tool === "custom_tool" && e.status === "searching");
      const doneEvents = statusEvents.filter((e) => e.tool === "custom_tool" && e.status === "done");
      expect(searchingEvents).toHaveLength(4);
      expect(doneEvents).toHaveLength(4);

      const toolResponses = toolTurnMessages.filter((m) => m.role === "tool");
      expect(toolResponses).toHaveLength(5);

      const firstContent = String(toolResponses[0]?.content || "");
      expect(firstContent).toContain("文摘观众");
      expect(firstContent).toContain("mid: 778899");
      expect(firstContent).toContain("BV1graphics01");
      expect(firstContent).toContain("已自动隐藏 1 条失效视频");
      expect(firstContent).toContain("fetch_video_context");

      const fifthContent = String(toolResponses[4]?.content || "");
      expect(fifthContent).toContain("已达上限");
      expect(fifthContent).toContain(`${MAX_READ_BILI_COLLECTIONS_CALLS_PER_TURN} 次`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("正确格式化目录列表、多命中候选目录、单夹信息、排序与跨源 scopeNotice", () => {
    const foldersText = formatCollectionsResultForTool({
      source: "folders",
      account: { mid: 778899, uname: "文摘观众" },
      folders: [
        { id: "1001", title: "默认收藏夹", kind: "created_folder", mediaCount: 20, isPrivate: false },
        {
          id: "3001",
          title: "AI 系统合集",
          kind: "collected_season",
          mediaCount: 12,
          isPrivate: false,
          ownerName: "合集作者"
        }
      ],
      items: [],
      totalCount: 2,
      filteredInvalidCount: 0,
      page: 1,
      pageSize: 2,
      hasMore: false
    });
    expect(foldersText).toContain("收藏夹与订阅合集目录");
    expect(foldersText).toContain("[1001] 默认收藏夹（自建收藏夹 · 公开 · 20 项）");
    expect(foldersText).toContain("[3001] AI 系统合集（订阅合集 · 公开 · 12 项 · UP: 合集作者）");

    const candidatesText = formatCollectionsResultForTool({
      source: "folder",
      candidates: [
        { id: "1002", title: "图形学资料", kind: "created_folder", mediaCount: 8, isPrivate: true },
        {
          id: "2001",
          title: "图形学书单",
          kind: "collected_folder",
          mediaCount: 15,
          isPrivate: false,
          ownerName: "某UP"
        }
      ],
      items: [],
      totalCount: 0,
      filteredInvalidCount: 0,
      page: 1,
      pageSize: 20,
      hasMore: false
    });
    expect(candidatesText).toContain("匹配到多个候选目录（共 2 个）");
    expect(candidatesText).toContain("[1002] 图形学资料（自建收藏夹 · 私密 · 8 项）");
    expect(candidatesText).toContain("UP: 某UP");

    const folderItemsText = formatCollectionsResultForTool({
      source: "folder",
      order: "view",
      folderInfo: {
        id: "3001",
        title: "AI 系统合集",
        kind: "collected_season",
        mediaCount: 12,
        ownerName: "合集作者"
      },
      scopeNotice: "订阅合集由扩展侧本地筛选与排序（最多抓取前 5 页 / 100 条）。",
      items: [
        {
          bvid: "BV1season0002",
          title: "AI 训练集群通信",
          author: "合集作者",
          durationSec: 900,
          sourceLabel: "AI 系统合集",
          invalid: false
        }
      ],
      totalCount: 12,
      filteredInvalidCount: 1,
      page: 1,
      pageSize: 20,
      hasMore: true,
      nextPage: 2
    });
    expect(folderItemsText).toContain("目标片单：AI 系统合集（订阅合集 · ID: 3001 · 共 12 项 · UP: 合集作者）");
    expect(folderItemsText).toContain("排序：最多播放");
    expect(folderItemsText).toContain("还有更多（下一页 page=2）");
    expect(folderItemsText).toContain("订阅合集由扩展侧本地筛选与排序");
  });

  it("拒绝非法 source / order / page / pageSize / includeInvalid 参数且不消耗本轮配额", async () => {
    const transport = vi.fn(createCollectionsTransport());
    const descriptor = createReadBiliCollectionsToolDescriptor({ transport });
    const statuses: ToolStatusPayload[] = [];
    const makeCtx = (parsedArgs: Record<string, unknown> | null, id: string) => ({
      call: {
        id,
        type: "function" as const,
        function: { name: READ_BILI_COLLECTIONS_TOOL_NAME, arguments: JSON.stringify(parsedArgs ?? {}) }
      },
      rawArguments: JSON.stringify(parsedArgs ?? {}),
      parsedArgs,
      hopIndex: 0,
      emitNotice: () => {},
      emitStatus: (payload: ToolStatusPayload) => statuses.push(payload)
    });

    expect((await descriptor.execute(makeCtx({ source: "bogus" }, "bad-0"))).content).toMatch(/参数无效.*source 必须是/);
    expect((await descriptor.execute(makeCtx({ order: "latest" }, "bad-1"))).content).toMatch(/参数无效.*order 必须是/);
    expect((await descriptor.execute(makeCtx({ page: 0 }, "bad-2"))).content).toMatch(/参数无效.*page 必须是/);
    expect((await descriptor.execute(makeCtx({ pageSize: -1 }, "bad-3"))).content).toMatch(/参数无效.*pageSize 必须是/);
    expect((await descriptor.execute(makeCtx({ includeInvalid: "true" }, "bad-4"))).content).toMatch(/参数无效.*includeInvalid 必须是/);

    expect(transport).not.toHaveBeenCalled();
    expect(statuses).toEqual([]);

    const okOutcome = await descriptor.execute(makeCtx({ source: "watchlater", keyword: "光照" }, "ok-1"));
    expect(okOutcome.content).toContain("BV1graphics01");
    expect(statuses.map((s) => s.status)).toEqual(["searching", "done"]);
  });
});
