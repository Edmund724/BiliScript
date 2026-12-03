import { describe, expect, it, vi } from "vitest";
import {
  createReadBiliCollectionsToolDescriptor,
  MAX_READ_BILI_COLLECTIONS_CALLS_PER_TURN,
  READ_BILI_COLLECTIONS_TOOL_NAME
} from "../../extension/ai/bili-collections-tool.js";
import { runToolLoop, type ToolStatusPayload } from "../../extension/ai/tool-loop.js";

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
});
