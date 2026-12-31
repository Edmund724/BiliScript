import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { describe, expect, it, vi } from "vitest";
import {
  buildMcpToolSearchDefinition,
  computeUtf8ByteLength,
  executeMcpToolSearch,
  formatUndisclosedMcpToolMessage,
  isMcpToolName,
  isMcpToolOversized,
  MCP_DISCLOSURE_THRESHOLD,
  MCP_TOOL_SEARCH_MAX_BYTES,
  MCP_TOOL_SEARCH_MAX_SELECT,
  MCP_TOOL_SEARCH_NAME,
  resolveMcpToolNamespace,
  shouldUseMcpProgressiveDisclosure,
  summarizeMcpNamespaces,
  type McpToolMetadata
} from "@biliscript/core/ai/mcp-tool-disclosure";
import {
  runToolLoop,
  type ToolApprovalRequest,
  type ToolDescriptor,
  type ToolStatusPayload
} from "@biliscript/core/ai/tool-loop";
import type { ChatToolDefinition } from "@biliscript/core/ai/protocol-adapter";
import type { AiProvider, ChatMessage } from "@biliscript/core/ai/types";

const PROVIDER: AiProvider = {
  id: "test-openai",
  name: "Test OpenAI",
  protocol: "openai",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-test",
  model: "gpt-4o-mini"
};

function makeMetadata(
  serverName: string,
  toolName: string,
  opts: { description?: string; parameters?: Record<string, unknown>; namespace?: string } = {}
): McpToolMetadata {
  const name = `mcp__${serverName}__${toolName}`;
  const description = opts.description ?? `${serverName} ${toolName} tool`;
  const parameters = opts.parameters ?? {
    type: "object",
    properties: { path: { type: "string", description: "target path" } },
    required: ["path"]
  };
  return {
    name,
    namespace: opts.namespace ?? serverName,
    description,
    definition: {
      type: "function",
      function: { name, description, parameters }
    }
  };
}

function makeMetadataBatch(
  count: number,
  serverName: string,
  opts: { descPrefix?: string; paramPaddingBytes?: number } = {}
): McpToolMetadata[] {
  const pad = opts.paramPaddingBytes ? "中".repeat(Math.ceil(opts.paramPaddingBytes / 3)) : "";
  return Array.from({ length: count }, (_, idx) => {
    const id = String(idx + 1).padStart(2, "0");
    return makeMetadata(serverName, `op_${id}`, {
      description: `${opts.descPrefix ?? "operation"} ${id}`,
      parameters: {
        type: "object",
        properties: {
          input: { type: "string", description: pad ? `${id}:${pad}` : `arg ${id}` }
        }
      }
    });
  });
}

function makeDescriptor(
  serverName: string,
  toolName: string,
  opts: {
    description?: string;
    parameters?: Record<string, unknown>;
    requiresApproval?: boolean;
    executeSpy?: (args: Record<string, unknown> | null) => void;
  } = {}
): ToolDescriptor<ToolStatusPayload> {
  const meta = makeMetadata(serverName, toolName, opts);
  return {
    name: meta.name,
    namespace: serverName,
    definition: meta.definition,
    ...(opts.requiresApproval ? { requiresApproval: true, defaultApprovalTitle: `执行 ${toolName}` } : {}),
    execute: async (ctx) => {
      if (opts.executeSpy) {
        opts.executeSpy(ctx.parsedArgs);
      }
      return { content: `ok:${meta.name}` };
    }
  };
}

function makeDescriptorBatch(
  count: number,
  serverName: string,
  opts: { requiresApproval?: boolean; executeSpy?: (args: Record<string, unknown> | null) => void; paramPaddingBytes?: number } = {}
): ToolDescriptor<ToolStatusPayload>[] {
  const pad = opts.paramPaddingBytes ? "x".repeat(opts.paramPaddingBytes) : "";
  return Array.from({ length: count }, (_, idx) => {
    const id = String(idx + 1).padStart(2, "0");
    return makeDescriptor(serverName, `tool_${id}`, {
      description: `${serverName} tool ${id}`,
      parameters: {
        type: "object",
        properties: { value: { type: "string", description: pad || `val ${id}` } }
      },
      ...(opts.requiresApproval !== undefined ? { requiresApproval: opts.requiresApproval } : {}),
      ...(opts.executeSpy ? { executeSpy: opts.executeSpy } : {})
    });
  });
}

function makeToolCallResponse(calls: Array<{ id: string; name: string; arguments: string }>): Response {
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

function makeFinalResponse(text: string): Response {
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

describe("mcp-tool-disclosure 纯函数逻辑", () => {
  it("阈值判定与 namespace 解析遵循 mcp__ 约定", () => {
    expect(isMcpToolName("mcp__github__search")).toBe(true);
    expect(isMcpToolName("mcp__")).toBe(false);
    expect(isMcpToolName("web_search")).toBe(false);
    expect(resolveMcpToolNamespace("mcp__github__search")).toBe("github");
    expect(resolveMcpToolNamespace("mcp__github__search", "custom_ns")).toBe("custom_ns");
    expect(shouldUseMcpProgressiveDisclosure(MCP_DISCLOSURE_THRESHOLD)).toBe(false);
    expect(shouldUseMcpProgressiveDisclosure(MCP_DISCLOSURE_THRESHOLD + 1)).toBe(true);

    const summary = summarizeMcpNamespaces([
      makeMetadata("obsidian", "read"),
      makeMetadata("github", "issues"),
      makeMetadata("github", "prs")
    ]);
    expect(summary).toEqual([
      { namespace: "github", count: 2 },
      { namespace: "obsidian", count: 1 }
    ]);

    const def = buildMcpToolSearchDefinition(summary, 3);
    expect(def.function.name).toBe(MCP_TOOL_SEARCH_NAME);
    expect(def.function.description).toContain("github (2), obsidian (1)");
  });

  it("空入参返回汇总与摘要且不自动披露工具，UTF-8 字节长度精确受控", () => {
    const tools = [...makeMetadataBatch(12, "github"), ...makeMetadataBatch(8, "obsidian")];
    const outcome = executeMcpToolSearch({ tools, args: {} });

    expect(outcome.response.mode).toBe("summary");
    expect(outcome.response.totalMcpTools).toBe(20);
    expect(outcome.response.totalNamespaces).toBe(2);
    expect(outcome.response.disclosed).toEqual([]);
    expect(outcome.newlyDisclosed).toEqual([]);
    expect(outcome.response.tools.every((item) => item.status === "summary" && item.parameters === undefined)).toBe(true);
    expect(outcome.response.byteLength).toBe(computeUtf8ByteLength(outcome.content));
    expect(outcome.response.byteLength).toBeLessThanOrEqual(MCP_TOOL_SEARCH_MAX_BYTES);
  });

  it("namespace 精确/前缀匹配、query 关键词及多条件组合过滤", () => {
    const tools = [
      makeMetadata("git", "status", { description: "查看仓库状态" }),
      makeMetadata("github", "list_issues", { description: "列出 issue" }),
      makeMetadata("github", "create_pr", { description: "创建 pull request" }),
      makeMetadata("obsidian", "search_notes", { description: "搜索本地笔记" })
    ];

    const prefixMatch = executeMcpToolSearch({ tools, args: { namespace: "git" } });
    expect(prefixMatch.response.tools.map((item) => item.name)).toEqual([
      "mcp__git__status",
      "mcp__github__create_pr",
      "mcp__github__list_issues"
    ]);

    const combined = executeMcpToolSearch({
      tools,
      args: { namespace: "git", query: "issue" }
    });
    expect(combined.response.disclosed).toEqual(["mcp__github__list_issues"]);

    const selectFiltered = executeMcpToolSearch({
      tools,
      args: {
        select: ["mcp__github__list_issues", "mcp__obsidian__search_notes", "mcp__missing__nope"],
        namespace: "github"
      }
    });
    expect(selectFiltered.response.mode).toBe("select");
    expect(selectFiltered.response.disclosed).toEqual(["mcp__github__list_issues"]);
    expect(selectFiltered.response.unknown).toEqual(["mcp__missing__nope"]);
    expect(selectFiltered.response.notice).toContain("mcp__missing__nope");
  });

  it("select 超出 16 个上限时截断并提示", () => {
    const tools = makeMetadataBatch(22, "notes");
    const requested = tools.map((item) => item.name);
    const outcome = executeMcpToolSearch({ tools, args: { select: requested } });

    expect(outcome.response.selectTruncated).toBe(true);
    expect(outcome.response.matchedCount).toBe(MCP_TOOL_SEARCH_MAX_SELECT);
    expect(outcome.response.disclosed).toHaveLength(MCP_TOOL_SEARCH_MAX_SELECT);
    expect(outcome.response.notice).toContain("22");
  });

  it("多字节 UTF-8 响应严格遵守 32 KB 硬上限并提前停止", () => {
    const tools = makeMetadataBatch(12, "kb", { paramPaddingBytes: 6000 });
    const outcome = executeMcpToolSearch({ tools, args: { namespace: "kb" } });

    expect(outcome.response.budgetTruncated).toBe(true);
    expect(outcome.response.truncatedCount).toBeGreaterThan(0);
    expect(outcome.response.disclosed.length).toBeGreaterThan(0);
    expect(outcome.response.disclosed.length).toBeLessThan(tools.length);
    expect(outcome.response.byteLength).toBe(computeUtf8ByteLength(outcome.content));
    expect(outcome.response.byteLength).toBeLessThanOrEqual(MCP_TOOL_SEARCH_MAX_BYTES);
  });

  it("单工具 Schema 超出 32 KB 标记为 oversized 且不加入 newlyDisclosed", () => {
    const giant = makeMetadata("big", "dump", {
      description: "超大 schema 工具",
      parameters: {
        type: "object",
        properties: { payload: { type: "string", description: "a".repeat(MCP_TOOL_SEARCH_MAX_BYTES + 1024) } }
      }
    });
    const normal = makeMetadata("big", "ping", { description: "轻量探活" });

    expect(isMcpToolOversized(giant)).toBe(true);
    expect(isMcpToolOversized(normal)).toBe(false);

    const outcome = executeMcpToolSearch({
      tools: [giant, normal],
      args: { select: [giant.name, normal.name] }
    });
    expect(outcome.response.oversized).toEqual([giant.name]);
    expect(outcome.response.disclosed).toEqual([normal.name]);
    expect(outcome.newlyDisclosed).toEqual([normal.name]);
    expect(outcome.response.tools[0]?.status).toBe("oversized");
    expect(outcome.response.tools[0]?.parameters).toBeUndefined();
    expect(outcome.response.byteLength).toBeLessThanOrEqual(MCP_TOOL_SEARCH_MAX_BYTES);
  });

  it("超长 unknown 列表不影响正常小工具的 oversized 判定且整包仍受 32 KB 约束", () => {
    const normal = makeMetadata("notes", "ping", { description: "轻量探活" });
    const longUnknowns = Array.from({ length: 15 }, (_, idx) => `mcp__missing__${"u".repeat(2200)}_${idx}`);

    const outcome = executeMcpToolSearch({
      tools: [normal],
      args: { select: [...longUnknowns, normal.name] }
    });

    expect(outcome.response.oversized).toBeUndefined();
    expect(outcome.response.byteLength).toBeLessThanOrEqual(MCP_TOOL_SEARCH_MAX_BYTES);
    expect(computeUtf8ByteLength(outcome.content)).toBeLessThanOrEqual(MCP_TOOL_SEARCH_MAX_BYTES);
  });
});

describe("runToolLoop 渐进式披露与审批门控", () => {
  it("外部 mcp__* 工具为 13 与 16 个时均保持直出且不暴露 mcp_tool_search", async () => {
    const sentTools13: ChatToolDefinition[][] = [];
    const fetch13 = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: ChatToolDefinition[] };
      sentTools13.push(body.tools ?? []);
      return makeFinalResponse("直出 13");
    });
    await runToolLoop({
      requestProfile: {
        provider: PROVIDER,
        stream: false,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl: fetch13 })
      },
      messages: [{ role: "user", content: "hi" }],
      maxToolCalls: 0,
      executeSearch: async () => ({ results: [], platform: "none" }),
      extraTools: makeDescriptorBatch(13, "obsidian")
    });
    expect(sentTools13[0]).toHaveLength(13);
    expect(sentTools13[0]?.map((item) => item.function.name)).not.toContain(MCP_TOOL_SEARCH_NAME);

    const sentTools16: ChatToolDefinition[][] = [];
    const fetch16 = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: ChatToolDefinition[] };
      sentTools16.push(body.tools ?? []);
      return makeFinalResponse("直出 16");
    });
    const result = await runToolLoop({
      requestProfile: {
        provider: PROVIDER,
        stream: false,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl: fetch16 })
      },
      messages: [{ role: "user", content: "hi" }],
      maxToolCalls: 0,
      executeSearch: async () => ({ results: [], platform: "none" }),
      extraTools: makeDescriptorBatch(MCP_DISCLOSURE_THRESHOLD, "obsidian")
    });
    expect(result).toBe("直出 16");
    expect(sentTools16[0]).toHaveLength(MCP_DISCLOSURE_THRESHOLD);
    expect(sentTools16[0]?.map((item) => item.function.name)).not.toContain(MCP_TOOL_SEARCH_NAME);
  });

  it("同一跳重复检索只登记一次，下一跳按原顺序保留普通工具并追加披露项", async () => {
    const selected = makeDescriptor("notes", "read");
    const restored = makeDescriptor("notes", "list");
    const local: ToolDescriptor<ToolStatusPayload> = {
      name: "local",
      definition: { type: "function", function: { name: "local", description: "本地", parameters: {} } },
      execute: () => ({ content: "ok" })
    };
    const disclosedMcpTools = new Set([restored.name]);
    const search = { name: MCP_TOOL_SEARCH_NAME, arguments: JSON.stringify({ select: [selected.name] }) };
    const sent: Array<{ tools: ChatToolDefinition[]; messages: ChatMessage[] }> = [];
    const rounds = [
      makeToolCallResponse([{ id: "s1", ...search }, { id: "s2", ...search }]),
      makeFinalResponse("完成")
    ];
    const fetchImpl = async (_url: RequestInfo | URL, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return rounds[sent.length - 1];
    };

    const result = await runToolLoop({
      requestProfile: {
        provider: PROVIDER,
        stream: false,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "system", content: "固定前缀" }, { role: "user", content: "hi" }],
      maxToolCalls: 0,
      executeSearch: async () => ({ results: [], platform: "none" }),
      extraTools: [selected, local, ...makeDescriptorBatch(15, "notes"), restored],
      disclosedMcpTools
    });

    expect(result).toBe("完成");
    const initial = [local.name, MCP_TOOL_SEARCH_NAME, restored.name];
    expect(sent[0]?.tools.map(tool => tool.function.name)).toEqual(initial);
    expect(sent[1]?.tools.map(tool => tool.function.name)).toEqual([...initial, selected.name]);
    const replies = sent[1]?.messages.filter(message => message.role === "tool");
    expect(JSON.parse(String(replies?.[0]?.content))).not.toHaveProperty("alreadyDisclosed");
    expect(JSON.parse(String(replies?.[1]?.content))).toMatchObject({ alreadyDisclosed: [selected.name] });
    expect([...disclosedMcpTools]).toEqual([restored.name, selected.name]);
  });

  it("外部 mcp__* 工具 > 16 时先仅暴露 mcp_tool_search，披露后下一 hop 可调用且保持 KV 前缀与审批门控", async () => {
    const executeSpy = vi.fn();
    const mcpTools = [
      ...makeDescriptorBatch(12, "github"),
      ...makeDescriptorBatch(5, "obsidian"),
      makeDescriptor("obsidian", "write_note", {
        description: "写入笔记",
        requiresApproval: true,
        executeSpy
      })
    ];
    const sentRequests: Array<{ tools: ChatToolDefinition[]; messages: ChatMessage[] }> = [];
    const rounds = [
      makeToolCallResponse([
        { id: "c1", name: "mcp__obsidian__write_note", arguments: '{"path":"/early.md"}' }
      ]),
      makeToolCallResponse([
        {
          id: "c2",
          name: MCP_TOOL_SEARCH_NAME,
          arguments: JSON.stringify({ select: ["mcp__obsidian__write_note"] })
        },
        { id: "c3", name: "mcp__obsidian__write_note", arguments: '{"path":"/same-hop.md"}' }
      ]),
      makeToolCallResponse([
        { id: "c4", name: "mcp__obsidian__write_note", arguments: '{"path":"/denied.md"}' },
        { id: "c5", name: "mcp__obsidian__write_note", arguments: '{"path":"/approved.md"}' },
        { id: "c6", name: "mcp__obsidian__write_note", arguments: '{"path":"/cached.md"}' }
      ]),
      makeFinalResponse("完成")
    ];
    let roundIdx = 0;
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        tools?: ChatToolDefinition[];
        messages: ChatMessage[];
      };
      sentRequests.push({ tools: body.tools ?? [], messages: body.messages });
      return rounds[roundIdx++] ?? makeFinalResponse("完成");
    });

    const approvals: ToolApprovalRequest[] = [];
    const decisions = ["deny", "allow-session"] as const;
    let dIdx = 0;
    const requestApproval = vi.fn(async (req: ToolApprovalRequest) => {
      approvals.push(req);
      return decisions[dIdx++] ?? "deny";
    });
    const toolContents: string[] = [];
    const disclosedMcpTools = new Set<string>();

    const answer = await runToolLoop({
      requestProfile: {
        provider: PROVIDER,
        stream: false,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [
        { role: "system", content: "静态系统前缀" },
        { role: "user", content: "写一篇笔记" }
      ],
      maxToolCalls: 0,
      executeSearch: async () => ({ results: [], platform: "none" }),
      extraTools: mcpTools,
      disclosedMcpTools,
      requestApproval,
      onToolTurn: (msgs) => {
        msgs.filter((m) => m.role === "tool").forEach((m) => toolContents.push(String(m.content)));
      }
    });

    expect(answer).toBe("完成");
    expect(sentRequests[0]?.tools.map((t) => t.function.name)).toEqual([MCP_TOOL_SEARCH_NAME]);
    expect(sentRequests[0]?.tools[0]?.function.description).toContain("github (12), obsidian (6)");
    expect(sentRequests[1]?.messages[0]?.content).toBe("静态系统前缀");
    expect(sentRequests[2]?.messages[0]?.content).toBe("静态系统前缀");
    expect(JSON.stringify(sentRequests[2]?.tools[0])).toBe(JSON.stringify(sentRequests[0]?.tools[0]));
    expect(sentRequests[2]?.tools.map((t) => t.function.name)).toEqual([
      MCP_TOOL_SEARCH_NAME,
      "mcp__obsidian__write_note"
    ]);
    expect(toolContents[0]).toBe(formatUndisclosedMcpToolMessage("mcp__obsidian__write_note"));
    expect(toolContents[2]).toBe(formatUndisclosedMcpToolMessage("mcp__obsidian__write_note"));
    expect(approvals).toHaveLength(2);
    expect(executeSpy).toHaveBeenCalledTimes(2);
    expect(executeSpy).toHaveBeenNthCalledWith(1, { path: "/approved.md" });
    expect(executeSpy).toHaveBeenNthCalledWith(2, { path: "/cached.md" });
    expect(disclosedMcpTools.has("mcp__obsidian__write_note")).toBe(true);
  });

  it("跨回合复用 disclosedMcpTools 且自动跳过 oversized 工具", async () => {
    const giantTool = makeDescriptor("big", "giant", {
      parameters: {
        type: "object",
        properties: { blob: { type: "string", description: "z".repeat(MCP_TOOL_SEARCH_MAX_BYTES + 1024) } }
      }
    });
    const mcpTools = [...makeDescriptorBatch(16, "obsidian"), giantTool];
    const sentTools: ChatToolDefinition[][] = [];
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: ChatToolDefinition[] };
      sentTools.push(body.tools ?? []);
      return makeFinalResponse("ok");
    });
    const disclosed = new Set<string>(["mcp__obsidian__tool_01", giantTool.name]);

    await runToolLoop({
      requestProfile: {
        provider: PROVIDER,
        stream: false,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "continue" }],
      maxToolCalls: 0,
      executeSearch: async () => ({ results: [], platform: "none" }),
      extraTools: mcpTools,
      disclosedMcpTools: disclosed
    });

    expect(sentTools[0]?.map((t) => t.function.name)).toEqual([
      MCP_TOOL_SEARCH_NAME,
      "mcp__obsidian__tool_01"
    ]);
  });
});
