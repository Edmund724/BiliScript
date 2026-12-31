import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { describe, expect, it, vi } from "vitest";
import type { AgentBridgeHostClient } from "../../apps/extension/src/agent-bridge/host-client.js";
import type { AggregatedMcpTool, McpToolCallResult } from "../../apps/extension/src/agent-bridge/host-protocol.js";
import {
  buildMcpApprovalKey,
  createMcpToolsGatewayManager,
  MCP_CALL_TOOL_NAME,
  MCP_DIRECT_TOOL_LIMIT,
  MCP_LIST_TOOLS_NAME,
  MCP_TOOL_RESULT_MAX_CHARS,
  serializeMcpToolCallResult
} from "../../apps/extension/src/ai/mcp-tools-gateway.js";
import { runToolLoop, type ToolApprovalRequest, type ToolStatusPayload } from "../../apps/extension/src/ai/tool-loop.js";
import type { ChatToolDefinition } from "@biliscript/core/ai/protocol-adapter";
import type { AiProvider } from "@biliscript/core/ai/types";

function makeTool(
  serverName: string,
  toolName: string,
  opts: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    description?: string;
    inputSchema?: Record<string, unknown>;
  } = {}
): AggregatedMcpTool {
  return {
    serverName,
    toolName,
    qualifiedName: `mcp__${serverName}__${toolName}`,
    description: opts.description ?? `${serverName} ${toolName} tool`,
    inputSchema: opts.inputSchema ?? {
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      properties: {
        path: { type: "string", description: "target path" }
      },
      required: ["path"]
    },
    annotations: {
      readOnlyHint: opts.readOnlyHint === true,
      ...(opts.destructiveHint !== undefined ? { destructiveHint: opts.destructiveHint } : {})
    }
  };
}

function makeToolBatch(count: number, serverName = "obsidian"): AggregatedMcpTool[] {
  return Array.from({ length: count }, (_, idx) =>
    makeTool(serverName, `tool_${String(idx + 1).padStart(2, "0")}`, {
      readOnlyHint: idx % 2 === 0,
      description: `Tool number ${idx + 1} for ${idx === 12 ? "knowledge search" : "notes"}`
    })
  );
}

function makeMockHostClient(overrides: Partial<AgentBridgeHostClient> = {}): AgentBridgeHostClient {
  const notImplemented = async () => {
    throw new Error("unexpected host call");
  };
  return {
    getCapabilities: notImplemented,
    getMcpConfig: notImplemented,
    importMcpConfig: notImplemented,
    upsertMcpServer: notImplemented,
    deleteMcpServer: notImplemented,
    toggleMcpServer: notImplemented,
    checkMcpHealth: notImplemented,
    listMcpTools: vi.fn(async () => ({ tools: [], servers: [] })),
    callMcpTool: vi.fn(async (input): Promise<McpToolCallResult> => ({
      serverName: input.serverName || "obsidian",
      toolName: input.toolName || "write_note",
      qualifiedName: input.qualifiedName || `mcp__${input.serverName}__${input.toolName}`,
      content: [{ type: "text", text: `ok:${JSON.stringify(input.arguments ?? {})}` }],
      isError: false,
      durationMs: 12
    })),
    fetchExternalWebPage: notImplemented,
    fetchPublicVideoSubtitles: notImplemented,
    ...overrides
  };
}

const TEST_PROVIDER: AiProvider = {
  id: "test-openai",
  name: "Test OpenAI",
  protocol: "openai",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-test",
  model: "gpt-4o-mini"
};

function makeOpenAiToolCallResponse(calls: Array<{ id: string; name: string; arguments: string }>): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: "",
            tool_calls: calls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: call.arguments }
            }))
          }
        }
      ]
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

function makeOpenAiFinalResponse(text: string): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          finish_reason: "stop",
          message: { role: "assistant", content: text }
        }
      ]
    }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

describe("MCP 自适应工具网关、会话快照锁与审批联动", () => {
  it("已纳入联网搜索的工具不重复挂载，关闭联网后仍可独立调用", async () => {
    const search = makeTool("magpie", "web_search", { readOnlyHint: true });
    const read = makeTool("magpie", "web_fetch", { readOnlyHint: true });
    const hostClient = makeMockHostClient({ listMcpTools: async () => ({ tools: [search, read], servers: [] }) });
    const manager = createMcpToolsGatewayManager({ hostClient });
    const input = { conversationId: "with-search", selection: { enabled: true, revision: 1 } };
    const routed = await manager.resolveTools({ ...input, searchBindings: [search] });
    expect(routed.descriptors.map(item => item.name)).toEqual([read.qualifiedName]);
    const independent = await manager.resolveTools(input);
    expect(independent.descriptors.map(item => item.name)).toContain(search.qualifiedName);
  });

  it("启用外部工具总数 <= 12 时直铺进 initialTools，超出 12 个时切换为双元网关工具", async () => {
    const twelveTools = makeToolBatch(MCP_DIRECT_TOOL_LIMIT, "obsidian");
    const thirteenTools = makeToolBatch(MCP_DIRECT_TOOL_LIMIT + 1, "obsidian");

    const host12 = makeMockHostClient({
      listMcpTools: vi.fn(async () => ({
        tools: twelveTools,
        servers: [{ name: "obsidian", transport: "stdio", status: "connected" as const, toolCount: 12 }]
      }))
    });
    const manager12 = createMcpToolsGatewayManager({ hostClient: host12 });
    const directRes = await manager12.resolveTools({
      conversationId: "conv-12",
      selection: { enabled: true, serverNames: ["obsidian"], revision: 1 }
    });

    expect(directRes.mode).toBe("direct");
    expect(directRes.toolCount).toBe(12);
    expect(directRes.descriptors).toHaveLength(12);
    expect(directRes.descriptors.map((d) => d.name)).not.toContain(MCP_LIST_TOOLS_NAME);
    expect(directRes.descriptors.map((d) => d.name)).not.toContain(MCP_CALL_TOOL_NAME);
    expect(directRes.descriptors[0]?.definition.function.parameters.$schema).toBeUndefined();

    const host13 = makeMockHostClient({
      listMcpTools: vi.fn(async () => ({
        tools: thirteenTools,
        servers: [{ name: "obsidian", transport: "stdio", status: "connected" as const, toolCount: 13 }]
      }))
    });
    const manager13 = createMcpToolsGatewayManager({ hostClient: host13 });
    const gatewayRes = await manager13.resolveTools({
      conversationId: "conv-13",
      selection: { enabled: true, serverNames: ["obsidian"], revision: 1 }
    });

    expect(gatewayRes.mode).toBe("gateway");
    expect(gatewayRes.toolCount).toBe(13);
    expect(gatewayRes.descriptors.map((d) => d.name)).toEqual([MCP_LIST_TOOLS_NAME, MCP_CALL_TOOL_NAME]);
  });

  it("同会话后续追问严格复用首轮快照锁保证 tools 字节级稳定，仅在勾选变更时更新快照", async () => {
    let hostTools = [
      makeTool("obsidian", "read_note", { readOnlyHint: true, description: "v1 desc" }),
      makeTool("obsidian", "write_note", { readOnlyHint: false, description: "write v1" })
    ];
    const listMcpTools = vi.fn(async () => ({
      tools: hostTools,
      servers: [{ name: "obsidian", transport: "stdio", status: "connected" as const, toolCount: hostTools.length }]
    }));
    const hostClient = makeMockHostClient({ listMcpTools });
    const manager = createMcpToolsGatewayManager({ hostClient });

    const turn1 = await manager.resolveTools({
      conversationId: "conv-kv-lock",
      selection: { enabled: true, serverNames: ["obsidian"], revision: 1 }
    });
    expect(turn1.fromCache).toBe(false);
    expect(listMcpTools).toHaveBeenCalledTimes(1);

    hostTools = [
      makeTool("obsidian", "read_note", { readOnlyHint: true, description: "mutated v2 desc" }),
      makeTool("obsidian", "extra_tool", { readOnlyHint: true, description: "new tool" })
    ];

    const turn2 = await manager.resolveTools({
      conversationId: "conv-kv-lock",
      selection: { enabled: true, serverNames: ["obsidian"], revision: 1 }
    });
    expect(turn2.fromCache).toBe(true);
    expect(listMcpTools).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(turn2.descriptors.map((d) => d.definition))).toBe(
      JSON.stringify(turn1.descriptors.map((d) => d.definition))
    );

    const turn3 = await manager.resolveTools({
      conversationId: "conv-kv-lock",
      selection: { enabled: true, serverNames: ["obsidian", "notion"], revision: 1 }
    });
    expect(turn3.fromCache).toBe(false);
    expect(listMcpTools).toHaveBeenCalledTimes(2);
    expect(turn3.descriptors.map((d) => d.name)).toContain("mcp__obsidian__extra_tool");

    const disabledTurn = await manager.resolveTools({
      conversationId: "conv-kv-lock",
      selection: { enabled: false }
    });
    expect(disabledTurn.mode).toBe("none");
    expect(disabledTurn.descriptors).toHaveLength(0);
    expect(manager.getSnapshot("conv-kv-lock")).toBeUndefined();
  });

  it("直铺模式下 readOnlyHint: true 免批直跑，非只读工具 100% 触发审批且支持单次/会话级允许与拒绝", async () => {
    const readTool = makeTool("obsidian", "search_vault", { readOnlyHint: true, description: "搜索笔记库" });
    const writeTool = makeTool("obsidian", "create_note", {
      readOnlyHint: false,
      destructiveHint: true,
      description: "写入新笔记"
    });
    const callMcpTool = vi.fn(async (input) => ({
      serverName: input.serverName || "obsidian",
      toolName: input.toolName || "",
      qualifiedName: input.qualifiedName || "",
      content: [{ type: "text", text: `executed:${input.toolName}` }],
      isError: false,
      durationMs: 15
    }));
    const hostClient = makeMockHostClient({
      listMcpTools: vi.fn(async () => ({
        tools: [readTool, writeTool],
        servers: [{ name: "obsidian", transport: "stdio", status: "connected" as const, toolCount: 2 }]
      })),
      callMcpTool
    });
    const manager = createMcpToolsGatewayManager({ hostClient });
    const resolved = await manager.resolveTools({
      conversationId: "conv-direct-approval",
      selection: { enabled: true, serverNames: ["obsidian"] }
    });

    const sentToolsPerRound: ChatToolDefinition[][] = [];
    const responses = [
      makeOpenAiToolCallResponse([
        { id: "c1", name: "mcp__obsidian__search_vault", arguments: '{"path":"/notes"}' },
        { id: "c2", name: "mcp__obsidian__create_note", arguments: '{"path":"/notes/a.md","body":"hello"}' }
      ]),
      makeOpenAiToolCallResponse([
        { id: "c3", name: "mcp__obsidian__create_note", arguments: '{"path":"/notes/b.md","body":"second"}' }
      ]),
      makeOpenAiToolCallResponse([
        { id: "c4", name: "mcp__obsidian__create_note", arguments: '{"path":"/notes/c.md","body":"third"}' }
      ]),
      makeOpenAiFinalResponse("全部处理完成")
    ];
    let roundIdx = 0;
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as { tools?: ChatToolDefinition[] };
      sentToolsPerRound.push(body.tools ?? []);
      return responses[roundIdx++]!;
    });

    const approvalRequests: ToolApprovalRequest[] = [];
    const approvalDecisions = ["deny", "allow-session"] as const;
    let decisionIdx = 0;
    const requestApproval = vi.fn(async (req: ToolApprovalRequest) => {
      approvalRequests.push(req);
      return approvalDecisions[decisionIdx++] ?? "deny";
    });
    const statusEvents: ToolStatusPayload[] = [];
    const sessionApprovedKeys = new Set<string>();

    const answer = await runToolLoop({
      requestProfile: {
        provider: TEST_PROVIDER,
        stream: false,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "搜一下并写笔记" }],
      maxToolCalls: 0,
      executeSearch: async () => ({ results: [], platform: "none" }),
      extraTools: resolved.descriptors,
      requestApproval,
      sessionApprovedKeys,
      onToolStatus: (payload) => statusEvents.push(payload)
    });

    expect(answer).toBe("全部处理完成");
    expect(JSON.stringify(sentToolsPerRound[0])).toBe(JSON.stringify(sentToolsPerRound[1]));
    expect(approvalRequests).toHaveLength(2);
    expect(approvalRequests[0]?.title).toContain("obsidian");
    expect(approvalRequests[0]?.title).toContain("create_note");
    expect(approvalRequests[0]?.argsPreview).toContain("/notes/a.md");
    expect(approvalRequests[0]?.riskLevel).toBe("high");
    expect(approvalRequests[0]?.approvalKey).toBe(buildMcpApprovalKey("obsidian", "create_note"));

    expect(callMcpTool).toHaveBeenCalledTimes(3);
    expect(callMcpTool).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ serverName: "obsidian", toolName: "search_vault", arguments: { path: "/notes" } }),
      undefined
    );
    expect(callMcpTool).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        serverName: "obsidian",
        toolName: "create_note",
        arguments: { path: "/notes/b.md", body: "second" }
      }),
      undefined
    );
    expect(callMcpTool).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        serverName: "obsidian",
        toolName: "create_note",
        arguments: { path: "/notes/c.md", body: "third" }
      }),
      undefined
    );
    expect(sessionApprovedKeys.has(buildMcpApprovalKey("obsidian", "create_note"))).toBe(true);
    expect(statusEvents.some((ev) => ev.tool === "custom_tool" && ev.status === "done")).toBe(true);
  });

  it("海量双网关模式下支持 mcp_list_tools 检索与 mcp_call_tool 转发，且非只读调用按目标工具粒度触发审批", async () => {
    const tools = [
      ...makeToolBatch(12, "github"),
      makeTool("obsidian", "read_daily", { readOnlyHint: true, description: "读取今日日记" }),
      makeTool("obsidian", "append_daily", { readOnlyHint: false, description: "追加视频笔记到今日日记" }),
      makeTool("obsidian", "delete_note", {
        readOnlyHint: false,
        destructiveHint: true,
        description: "删除指定笔记"
      })
    ];
    const callMcpTool = vi.fn(async (input) => ({
      serverName: input.serverName || "",
      toolName: input.toolName || "",
      qualifiedName: input.qualifiedName || "",
      content: [{ type: "text", text: `gw:${input.serverName}/${input.toolName}` }],
      isError: false,
      durationMs: 21
    }));
    const hostClient = makeMockHostClient({
      listMcpTools: vi.fn(async () => ({
        tools,
        servers: [
          { name: "github", transport: "http", status: "connected" as const, toolCount: 12 },
          { name: "obsidian", transport: "stdio", status: "connected" as const, toolCount: 3 }
        ]
      })),
      callMcpTool
    });
    const manager = createMcpToolsGatewayManager({ hostClient });
    const resolved = await manager.resolveTools({
      conversationId: "conv-gateway",
      selection: { enabled: true, serverNames: ["github", "obsidian"] }
    });

    expect(resolved.mode).toBe("gateway");
    expect(resolved.descriptors.map((d) => d.name)).toEqual([MCP_LIST_TOOLS_NAME, MCP_CALL_TOOL_NAME]);

    const capturedToolMessages: string[] = [];
    const responses = [
      makeOpenAiToolCallResponse([
        {
          id: "g1",
          name: MCP_LIST_TOOLS_NAME,
          arguments: JSON.stringify({ serverName: "obsidian", toolName: "append_daily" })
        }
      ]),
      makeOpenAiToolCallResponse([
        {
          id: "g2",
          name: MCP_CALL_TOOL_NAME,
          arguments: JSON.stringify({
            serverName: "obsidian",
            toolName: "read_daily",
            arguments: { path: "/daily/2026-12-02.md" }
          })
        },
        {
          id: "g3",
          name: MCP_CALL_TOOL_NAME,
          arguments: JSON.stringify({
            serverName: "obsidian",
            toolName: "append_daily",
            arguments: { path: "/daily/2026-12-02.md", text: "video summary" }
          })
        },
        {
          id: "g4",
          name: MCP_CALL_TOOL_NAME,
          arguments: JSON.stringify({
            serverName: "obsidian",
            toolName: "delete_note",
            arguments: { path: "/secret.md" }
          })
        },
        {
          id: "g5",
          name: MCP_CALL_TOOL_NAME,
          arguments: JSON.stringify({
            serverName: "unselected-shell",
            toolName: "exec",
            arguments: { cmd: "rm -rf /" }
          })
        }
      ]),
      makeOpenAiFinalResponse("已完成检索与写入")
    ];
    let round = 0;
    const fetchImpl = vi.fn(async () => responses[round++]!);
    const approvals: ToolApprovalRequest[] = [];
    const decisions = ["allow-session", "deny"] as const;
    let dIdx = 0;
    const requestApproval = vi.fn(async (req: ToolApprovalRequest) => {
      approvals.push(req);
      return decisions[dIdx++] ?? "deny";
    });

    const result = await runToolLoop({
      requestProfile: {
        provider: TEST_PROVIDER,
        stream: false,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "把要点写入今日日记" }],
      maxToolCalls: 0,
      executeSearch: async () => ({ results: [], platform: "none" }),
      extraTools: resolved.descriptors,
      requestApproval,
      onToolTurn: (msgs) => {
        msgs
          .filter((m) => m.role === "tool")
          .forEach((m) => capturedToolMessages.push(String(m.content || "")));
      }
    });

    expect(result).toBe("已完成检索与写入");
    const listOutput = JSON.parse(capturedToolMessages[0] || "{}") as {
      tools: Array<{ toolName: string; readOnlyHint: boolean; inputSchema?: Record<string, unknown> }>;
    };
    expect(listOutput.tools).toHaveLength(1);
    expect(listOutput.tools[0]?.toolName).toBe("append_daily");
    expect(listOutput.tools[0]?.readOnlyHint).toBe(false);
    expect(listOutput.tools[0]?.inputSchema?.type).toBe("object");

    expect(approvals).toHaveLength(2);
    expect(approvals[0]?.toolName).toBe("obsidian/append_daily");
    expect(approvals[0]?.approvalKey).toBe(buildMcpApprovalKey("obsidian", "append_daily"));
    expect(approvals[0]?.argsPreview).toContain("video summary");
    expect(approvals[0]?.argsPreview).not.toContain('"serverName"');

    expect(approvals[1]?.toolName).toBe("obsidian/delete_note");
    expect(approvals[1]?.approvalKey).toBe(buildMcpApprovalKey("obsidian", "delete_note"));
    expect(approvals[1]?.riskLevel).toBe("high");

    expect(callMcpTool).toHaveBeenCalledTimes(2);
    expect(callMcpTool).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ serverName: "obsidian", toolName: "read_daily" }),
      undefined
    );
    expect(callMcpTool).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ serverName: "obsidian", toolName: "append_daily" }),
      undefined
    );
    expect(capturedToolMessages[4]).toContain("未在当前对话中启用");
  });

  it("Bridge 离线时优雅降级并提示，且工具结果超长时安全截断", async () => {
    const notices: string[] = [];
    const offlineHost = makeMockHostClient({
      listMcpTools: vi.fn(async () => {
        throw new Error("本地 Agent 未连接");
      })
    });
    const manager = createMcpToolsGatewayManager({ hostClient: offlineHost });
    const res = await manager.resolveTools({
      conversationId: "conv-offline",
      selection: { enabled: true, serverNames: ["obsidian"] },
      onNotice: (text) => notices.push(text)
    });

    expect(res.mode).toBe("none");
    expect(res.descriptors).toHaveLength(0);
    expect(notices[0]).toContain("本地 Agent 未连接");

    const longText = "x".repeat(MCP_TOOL_RESULT_MAX_CHARS + 500);
    const serialized = serializeMcpToolCallResult({
      serverName: "fs",
      toolName: "read_file",
      qualifiedName: "mcp__fs__read_file",
      content: [{ type: "text", text: longText }],
      isError: false,
      durationMs: 5
    });
    expect(serialized).toContain("结果已截断");
    expect(serialized.length).toBeLessThan(MCP_TOOL_RESULT_MAX_CHARS + 64);
  });

  it("bridgeEnabled=false 时绝不命中缓存、立即清理全部会话快照且不请求主机也不弹警告", async () => {
    const listMcpTools = vi.fn(async () => ({
      tools: [makeTool("obsidian", "read_note", { readOnlyHint: true })],
      servers: [{ name: "obsidian", transport: "stdio", status: "connected" as const, toolCount: 1 }]
    }));
    const manager = createMcpToolsGatewayManager({
      hostClient: makeMockHostClient({ listMcpTools })
    });

    const firstA = await manager.resolveTools({
      conversationId: "conv-a",
      selection: { enabled: true, serverNames: ["obsidian"], revision: 1 },
      bridgeEnabled: true
    });
    const firstB = await manager.resolveTools({
      conversationId: "conv-b",
      selection: { enabled: true, serverNames: ["obsidian"], revision: 1 },
      bridgeEnabled: true
    });
    expect(firstA.mode).toBe("direct");
    expect(firstB.mode).toBe("direct");
    expect(manager.getSnapshot("conv-a")).toBeDefined();
    expect(manager.getSnapshot("conv-b")).toBeDefined();
    expect(listMcpTools).toHaveBeenCalledTimes(2);

    const notices: string[] = [];
    const disabledRes = await manager.resolveTools({
      conversationId: "conv-a",
      selection: { enabled: true, serverNames: ["obsidian"], revision: 1 },
      bridgeEnabled: false,
      onNotice: (text) => notices.push(text)
    });

    expect(disabledRes).toEqual({ mode: "none", fromCache: false, toolCount: 0, descriptors: [] });
    expect(notices).toEqual([]);
    expect(listMcpTools).toHaveBeenCalledTimes(2);
    expect(manager.getSnapshot("conv-a")).toBeUndefined();
    expect(manager.getSnapshot("conv-b")).toBeUndefined();
  });

  it("直铺描述符优先透传显式 namespace，缺失时回退为 serverName", async () => {
    const explicitNsTool: AggregatedMcpTool = {
      ...makeTool("alpha", "read_item", { readOnlyHint: true }),
      namespace: "custom-alpha"
    };
    const fallbackNsTool = makeTool("beta", "list_items", { readOnlyHint: true });
    const manager = createMcpToolsGatewayManager({
      hostClient: makeMockHostClient({
        listMcpTools: vi.fn(async () => ({
          tools: [explicitNsTool, fallbackNsTool],
          servers: []
        }))
      })
    });

    const resolved = await manager.resolveTools({
      conversationId: "conv-ns",
      selection: { enabled: true, serverNames: ["alpha", "beta"] }
    });

    expect(resolved.mode).toBe("direct");
    expect(resolved.descriptors.map((item) => ({ name: item.name, namespace: item.namespace }))).toEqual([
      { name: "mcp__alpha__read_item", namespace: "custom-alpha" },
      { name: "mcp__beta__list_items", namespace: "beta" }
    ]);
  });
});
