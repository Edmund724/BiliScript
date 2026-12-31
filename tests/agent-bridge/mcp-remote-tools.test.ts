import { describe, expect, it, vi } from "vitest";
import { createRemoteMcpHandler, handleMcpJsonRpc } from "../../agent-bridge/mcp-rpc.mjs";

const video = "BV1xx411c7mD";

function call(name: string, args: Record<string, unknown>) {
  return JSON.stringify({ jsonrpc: "2.0", id: "remote", method: "tools/call", params: { name, arguments: args } });
}

describe("远程 MCP 单视频权限", () => {
  it.each([
    ["biliscript_fetch", {}],
    ["biliscript_fetch", { video: "https://example.org/video" }],
    ["biliscript_fetch", { video: "https://www.bilibili.com/opus/123?bvid=" + video }],
    ["biliscript_fetch", { video: "https://b23.tv/abc" }],
    ["biliscript_subtitles", { video: "bangumi:ss123" }],
    ["biliscript_comments", { tabId: 42 }],
    ["biliscript_frame", { tabId: 42, times: [10, 20] }],
    ["biliscript_parts", { video, scope: "season" }],
    ["biliscript_search_parts", { keyword: "内容", scope: "series", mid: "1", listId: "2" }]
  ] as const)("拦截 %s 未获授权的目标 %j", async (name, args) => {
    const executeDaemon = vi.fn();
    const remote = createRemoteMcpHandler({ executeDaemon });
    await expect(remote(call(name, args))).resolves.toMatchObject({
      id: "remote", error: { code: -32003, data: { error_code: "PERMISSION_DENIED", retryable: false } }
    });
    expect(executeDaemon).not.toHaveBeenCalled();
  });

  it("扩展离线时拒绝自动配对，仅执行请求的工具", async () => {
    const executeDaemon = vi.fn().mockRejectedValue(Object.assign(new Error("扩展未连接"), { extensionOnline: false }));
    const remote = createRemoteMcpHandler({ executeDaemon, allowPrivate: true, allowTranscribe: true });
    await expect(remote(call("biliscript_frame", { video, time: 10 })))
      .resolves.toMatchObject({ result: { isError: true } });
    expect(executeDaemon).toHaveBeenCalledExactlyOnceWith("frame", expect.objectContaining({ bvid: video }));
  });

  it("开放片单后可用明确的 tabId 读取视频，仍禁止隐式当前页或网页", async () => {
    const executeDaemon = vi.fn().mockResolvedValue({ comments: [] });
    const remote = createRemoteMcpHandler({ executeDaemon, allowPrivate: true });
    await expect(remote(call("biliscript_comments", { tabId: 42 }))).resolves.toHaveProperty("result.content");
    await expect(remote(call("biliscript_frame", {}))).resolves.toMatchObject({ error: { code: -32003 } });
    await expect(remote(call("biliscript_fetch", { video: "https://example.org" })))
      .resolves.toMatchObject({ error: { code: -32003 } });
    expect(executeDaemon).toHaveBeenCalledExactlyOnceWith("comments", { tabId: 42 });
  });

  it("远程参数描述只列可用目标，不修改本地工具定义", async () => {
    const executeDaemon = vi.fn();
    const remote = createRemoteMcpHandler({ executeDaemon });
    const request = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const result = await remote(JSON.stringify(request));
    expect(result).toMatchObject({ result: { tools: expect.arrayContaining([
      expect.objectContaining({
        name: "biliscript_fetch",
        inputSchema: expect.objectContaining({ required: ["video"] })
      }),
      expect.objectContaining({
        name: "biliscript_search_parts",
        inputSchema: expect.objectContaining({ required: ["video", "keyword"] })
      })
    ]) } });
    expect(JSON.stringify(result)).not.toMatch(/tabId|listId|season|series|网页/);
    const local = await handleMcpJsonRpc(request, executeDaemon);
    expect(JSON.stringify(local)).toContain("tabId");
    expect(JSON.stringify(local)).toContain("listId");
  });
});
