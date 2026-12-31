import { describe, expect, it, vi } from "vitest";
import { createRemoteMcpHandler, handleMcpJsonRpc } from "../../agent-bridge/mcp-rpc.mjs";
import { parseCliArgs } from "../../skills/biliscript/scripts/biliscript.mjs";

const video = "BV1xx411c7mD";

function call(name: string, args: Record<string, unknown>) {
  return JSON.stringify({ jsonrpc: "2.0", id: "remote", method: "tools/call", params: { name, arguments: args } });
}

describe("远程 MCP 单视频权限", () => {
  it.each([
    ["biliscript_task_status", { taskId: "asr_" + "a".repeat(32) }],
    ["biliscript_transcribe", { video, background: true }],
    ["biliscript_transcribe", { video, wait_seconds: 0 }]
  ] as const)("缺少授权归属的旧访问令牌不能执行异步操作 %s %j", async (name, args) => {
    const executeDaemon = vi.fn();
    const remote = createRemoteMcpHandler({ executeDaemon, allowTranscribe: true });
    await expect(remote(call(name, args))).resolves.toMatchObject({
      error: { code: -32003, message: expect.stringContaining("刷新令牌") }
    });
    expect(executeDaemon).not.toHaveBeenCalled();
  });

  it("CLI 只追加完整的回调 URI，拒绝旧的整域参数和不安全的地址", () => {
    const endpoints = ["https://example.org/oauth/callback", "http://localhost:7777/callback"];
    expect(parseCliArgs(["mcp-http", "--allow-redirect-uri", endpoints[0], "--allow-redirect-uri", endpoints[1]]))
      .toMatchObject({ command: "mcp-http", options: { redirectUris: endpoints } });
    expect(parseCliArgs(["mcp-http", "--allow-redirect-host", "example.org"])).toHaveProperty("error");
    expect(parseCliArgs(["mcp-http", "--allow-redirect-uri", "http://example.org/callback"])).toHaveProperty("error");
    expect(parseCliArgs(["mcp-http", "--allow-redirect-uri", "https://claude.ai/cb"])).toHaveProperty("error");
  });

  it.each([{ video }, { video, mode: "single" }])("默认拒绝返回播放器当前画面和播放进度 %j", async args => {
    const executeDaemon = vi.fn();
    const remote = createRemoteMcpHandler({ executeDaemon });
    await expect(remote(call("biliscript_frame", args))).resolves.toMatchObject({
      error: { code: -32003, data: { error_code: "PERMISSION_DENIED" } }
    });
    expect(executeDaemon).not.toHaveBeenCalled();
  });

  it.each([
    [false, { video, time: 0 }],
    [false, { video, times: [2] }],
    [false, { video, mode: "storyboard" }],
    [true, { video }]
  ] as const)("截帧携带已核准权限，个人权限 %s 目标 %j", async (allowPrivate, args) => {
    const executeDaemon = vi.fn().mockResolvedValue({
      frames: [{ data: "/9j/AA==", targetTime: 0, currentTime: 0 }]
    });
    const remote = createRemoteMcpHandler({ executeDaemon, allowPrivate });
    await expect(remote(call("biliscript_frame", args))).resolves.toMatchObject({
      result: { content: [expect.objectContaining({ type: "text" }), expect.objectContaining({ type: "image" })] }
    });
    expect(executeDaemon).toHaveBeenCalledExactlyOnceWith("remote-video", expect.objectContaining({
      command: "frame", bvid: video, remote: { allowPrivate, allowTranscribe: false }
    }));
  });

  it("远程只读与本地 stdio 对同一目标使用独立的权限边界", async () => {
    const executeDaemon = vi.fn().mockResolvedValue({ subtitle: { items: [] } });
    const request = call("biliscript_subtitles", { video });
    await createRemoteMcpHandler({ executeDaemon })(request);
    await handleMcpJsonRpc(JSON.parse(request), executeDaemon);
    expect(executeDaemon.mock.calls).toEqual([
      ["remote-video", { command: "subtitles", bvid: video, remote: { allowPrivate: false, allowTranscribe: false } }],
      ["subtitles", { bvid: video }]
    ]);
  });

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
    expect(executeDaemon).toHaveBeenCalledExactlyOnceWith("remote-video", expect.objectContaining({
      command: "frame", bvid: video, remote: { allowPrivate: true, allowTranscribe: true }
    }));
  });

  it("开放片单后可用明确的 tabId 读取视频，仍禁止隐式当前页或网页", async () => {
    const executeDaemon = vi.fn().mockResolvedValue({ comments: [] });
    const remote = createRemoteMcpHandler({ executeDaemon, allowPrivate: true });
    await expect(remote(call("biliscript_comments", { tabId: 42 }))).resolves.toHaveProperty("result.content");
    await expect(remote(call("biliscript_frame", {}))).resolves.toMatchObject({ error: { code: -32003 } });
    await expect(remote(call("biliscript_fetch", { video: "https://example.org" })))
      .resolves.toMatchObject({ error: { code: -32003 } });
    expect(executeDaemon).toHaveBeenCalledExactlyOnceWith("remote-video", {
      command: "comments", tabId: 42, remote: { allowPrivate: true, allowTranscribe: false }
    });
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
