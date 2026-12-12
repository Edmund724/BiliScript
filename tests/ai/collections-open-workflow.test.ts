import { describe, expect, it, vi } from "vitest";
import {
  buildMessages,
  STATIC_VIDEO_WORKFLOW_GUIDANCE_PROMPT
} from "../../apps/extension/src/ai/context.js";
import {
  createReadBiliCollectionsToolDescriptor,
  READ_BILI_COLLECTIONS_TOOL_NAME
} from "../../apps/extension/src/ai/bili-collections-tool.js";
import {
  createOpenVideoToolDescriptor,
  OPEN_VIDEO_TOOL_NAME
} from "../../apps/extension/src/ai/open-video-tool.js";
import {
  FETCH_VIDEO_CONTEXT_TOOL_NAME
} from "../../apps/extension/src/ai/cross-video-tools.js";
import {
  READ_TRANSCRIPT_RANGE_TOOL_NAME,
  runToolLoop,
  type ToolStatusPayload
} from "../../apps/extension/src/ai/tool-loop.js";
import { openOrFocusVideoTab, type OpenVideoHostAdapter } from "../../apps/extension/src/agent-bridge/open-video.js";

function createWorkflowCollectionsTransport() {
  return async (url: string) => {
    if (url.includes("/x/web-interface/nav")) {
      return { code: 0, data: { isLogin: true, mid: 10086, uname: "双站学习者" } };
    }
    if (url.includes("/x/v2/history/toview/web")) {
      return {
        code: 0,
        data: {
          count: 1,
          list: [
            {
              aid: 5001,
              bvid: "BV1shader0001",
              title: "光线追踪核心公式推导",
              owner: { mid: 201, name: "渲染实验室" },
              duration: 900,
              videos: 2,
              pubdate: 1735000000,
              add_at: 1735100000,
              progress: 0,
              desc: "从渲染方程到蒙特卡洛路径追踪",
              state: 0
            }
          ]
        }
      };
    }
    if (url.includes("/x/v3/fav/folder/created/list-all")) {
      return {
        code: 0,
        data: {
          count: 1,
          list: [{ id: 10001, fid: 10001, mid: 10086, attr: 0, title: "默认收藏夹", media_count: 1 }]
        }
      };
    }
    if (url.includes("/x/v3/fav/resource/list")) {
      return {
        code: 0,
        data: {
          info: { id: 10001, title: "默认收藏夹", media_count: 1 },
          medias: [],
          has_more: false
        }
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };
}

describe("三段式工作流端到端回归：跨源搜片单 → 后台精读 → 受控打开观看（#74）", () => {
  it("固定系统提示词前缀包含三段式协同规范且同一会话多轮间字节恒定（KV 缓存锁稳定）", () => {
    const baseCtx = {
      site: "youtube" as const,
      title: "Rendering Equation Explained",
      author: "Graphics Channel",
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      subtitleBody: [{ from: 0, to: 15, content: "Welcome to rendering equation." }]
    };

    const turn1 = buildMessages({
      context: baseCtx,
      userPrompt: "帮我查 B 站收藏夹里的光线追踪视频"
    });
    const turn2 = buildMessages({
      context: baseCtx,
      history: [
        { role: "user", content: "帮我查 B 站收藏夹里的光线追踪视频" },
        { role: "assistant", content: "找到了 BV1shader0001。" }
      ],
      userPrompt: "帮我打开那支视频并跳到 03:20"
    });

    const sys1 = String(turn1[0]?.content || "");
    const sys2 = String(turn2[0]?.content || "");
    expect(sys1).toBe(sys2);
    expect(sys1).toContain(STATIC_VIDEO_WORKFLOW_GUIDANCE_PROMPT);
    expect(sys1).toContain("search_watched_library");
    expect(sys1).toContain("read_bili_collections");
    expect(sys1).toContain("fetch_video_context");
    expect(sys1).toContain("open_video");
  });

  it("在 YouTube 宿主对话中完成 跨源查片单 → 后台拉取与区间逐字稿精读 → 带秒数打开 B 站视频且绝不覆盖原宿主标签页", async () => {
    const hostTab: chrome.tabs.Tab = {
      id: 42,
      windowId: 10,
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      active: true
    } as chrome.tabs.Tab;
    const openTabs: chrome.tabs.Tab[] = [hostTab];
    const updatedCalls: Array<{ tabId: number; props: chrome.tabs.UpdateProperties }> = [];
    const createdCalls: Array<chrome.tabs.CreateProperties> = [];
    const focusedWindows: number[] = [];

    const mockOpenHost: OpenVideoHostAdapter = {
      queryTabs: async () => openTabs.slice(),
      createTab: async (props) => {
        createdCalls.push(props);
        const created = { id: 88, windowId: 10, url: props.url, active: props.active !== false } as chrome.tabs.Tab;
        openTabs.push(created);
        return created;
      },
      updateTab: async (tabId, props) => {
        updatedCalls.push({ tabId, props });
        return { id: tabId, windowId: 10, url: props.url, active: props.active } as chrome.tabs.Tab;
      },
      focusWindow: async (windowId) => {
        focusedWindows.push(windowId);
      },
      seekTabVideo: async () => false
    };

    const collectionsDescriptor = createReadBiliCollectionsToolDescriptor({
      transport: createWorkflowCollectionsTransport()
    });
    const openVideoDescriptor = createOpenVideoToolDescriptor({
      execute: (input) => openOrFocusVideoTab(input, { host: mockOpenHost })
    });
    const fetchContextDescriptor = {
      name: FETCH_VIDEO_CONTEXT_TOOL_NAME,
      definition: {
        type: "function" as const,
        function: {
          name: FETCH_VIDEO_CONTEXT_TOOL_NAME,
          description: "fetch cross video context",
          parameters: {
            type: "object",
            properties: { target: { type: "string" } },
            required: ["target"]
          }
        }
      },
      requiresApproval: false,
      execute: async () => ({
        content: "视频《光线追踪核心公式推导》（BV1shader0001）：章节 03:20 渲染方程核心公式推导"
      })
    };

    const statuses: ToolStatusPayload[] = [];
    const approvalSpy = vi.fn();
    let hop = 0;

    const fetchMock = vi.fn(async () => {
      hop += 1;
      if (hop === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call-1",
                      type: "function",
                      function: {
                        name: READ_BILI_COLLECTIONS_TOOL_NAME,
                        arguments: JSON.stringify({ source: "all", keyword: "光线追踪" })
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
      if (hop === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call-2",
                      type: "function",
                      function: {
                        name: FETCH_VIDEO_CONTEXT_TOOL_NAME,
                        arguments: JSON.stringify({ target: "BV1shader0001" })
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
      if (hop === 3) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call-3",
                      type: "function",
                      function: {
                        name: READ_TRANSCRIPT_RANGE_TOOL_NAME,
                        arguments: JSON.stringify({ from: 195, to: 240, video: "BV1shader0001" })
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
      if (hop === 4) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "call-4",
                      type: "function",
                      function: {
                        name: OPEN_VIDEO_TOOL_NAME,
                        arguments: JSON.stringify({ video: "BV1shader0001", time: "03:20", active: true })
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
                content: "已为你核验 BV1shader0001 并在新标签页定位到 03:20。"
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
        messages: buildMessages({
          context: {
            site: "youtube",
            title: "Rendering Equation Explained",
            url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            subtitleBody: [{ from: 0, to: 10, content: "Intro" }]
          },
          userPrompt: "找一下我片单里的光线追踪视频，确认公式推导在几分几秒并帮我打开"
        }),
        maxToolCalls: 6,
        executeSearch: async () => ({ results: [], platform: "none" }),
        readTranscriptRange: async () => ({
          from: 195,
          to: 240,
          rangeLabel: "03:15 - 04:00",
          totalMatched: 1,
          returnedCount: 1,
          truncated: false,
          content: "[03:20] 这里正式写出渲染方程积分形式。"
        }),
        extraTools: [collectionsDescriptor, fetchContextDescriptor, openVideoDescriptor],
        requestApproval: approvalSpy,
        onToolStatus: (payload) => statuses.push(payload)
      });

      expect(finalText).toContain("BV1shader0001");
      expect(approvalSpy).not.toHaveBeenCalled();
      expect(createdCalls).toEqual([
        { url: "https://www.bilibili.com/video/BV1shader0001/?t=200", active: true }
      ]);
      expect(updatedCalls.some((c) => c.tabId === hostTab.id)).toBe(false);
      expect(hostTab.url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
      expect(focusedWindows).toContain(10);
      expect(statuses.some((s) => s.tool === "custom_tool" && s.toolName === READ_BILI_COLLECTIONS_TOOL_NAME && s.status === "done")).toBe(true);
      expect(statuses.some((s) => s.tool === "custom_tool" && s.toolName === OPEN_VIDEO_TOOL_NAME && s.status === "done")).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
