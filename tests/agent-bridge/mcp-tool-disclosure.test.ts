import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpHub } from "../../agent-bridge/mcp-hub.mjs";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import {
  MCP_TOOL_SEARCH_NAME,
  summarizeMcpNamespaces
} from "@biliscript/core/ai/mcp-tool-disclosure";
import {
  runToolLoop,
  type ToolApprovalRequest,
  type ToolDescriptor,
  type ToolExecutionContext,
  type ToolStatusPayload
} from "@biliscript/core/ai/tool-loop";
import type { AggregatedMcpTool } from "../../apps/extension/src/agent-bridge/host-protocol.js";
import type { ChatToolDefinition } from "@biliscript/core/ai/protocol-adapter";
import type { AiProvider } from "@biliscript/core/ai/types";

const TEST_PROVIDER: AiProvider = {
  id: "test-openai",
  name: "Test OpenAI",
  protocol: "openai",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-test",
  model: "gpt-4o-mini"
};

function writeMockStdioServer(dir: string, filename: string, toolCount: number, prefix: string): string {
  const filePath = join(dir, filename);
  const script = `import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
const tools = Array.from({ length: ${toolCount} }, (_, i) => {
  const id = String(i + 1).padStart(2, "0");
  return {
    name: "${prefix}_" + id,
    description: "${prefix} tool " + id,
    inputSchema: { type: "object", properties: { msg: { type: "string" } } },
    annotations: { readOnlyHint: i !== 0 }
  };
});
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.id === undefined) return;
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "${prefix}", version: "1.0.0" }
      }
    });
    return;
  }
  if (msg.method === "ping") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
    return;
  }
  if (msg.method === "tools/list") {
    send({ jsonrpc: "2.0", id: msg.id, result: { tools } });
    return;
  }
  if (msg.method === "tools/call") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { content: [{ type: "text", text: "called:" + msg.params?.name + ":" + String(msg.params?.arguments?.msg || "") }] }
    });
  }
});
`;
  writeFileSync(filePath, script, "utf8");
  return filePath;
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

describe("mcp-hub 元数据兼容与渐进式披露集成", () => {
  it("listTools 稳定携带 serverName 与 namespace，并可与 runToolLoop 渐进式披露及审批门控串联", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "bs-mcp-disclosure-"));
    cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }));
    const configPath = join(tempDir, "mcp-servers.json");
    const alphaScript = writeMockStdioServer(tempDir, "alpha.mjs", 12, "alpha");
    const betaScript = writeMockStdioServer(tempDir, "beta.mjs", 6, "beta");

    const hub = createMcpHub({ configPath, killGraceMs: 200 });
    cleanups.push(() => hub.closeAll());

    await hub.importConfig({
      mcpServers: {
        alpha: { command: process.execPath, args: [alphaScript] },
        beta: { command: process.execPath, args: [betaScript] }
      }
    });

    const listResult = (await hub.listTools()) as { tools: AggregatedMcpTool[] };
    expect(listResult.tools).toHaveLength(18);
    expect(listResult.tools.every((tool: AggregatedMcpTool) => typeof tool.serverName === "string" && tool.namespace === tool.serverName)).toBe(true);

    const namespaces = summarizeMcpNamespaces(
      listResult.tools.map((tool: AggregatedMcpTool) => ({ name: tool.qualifiedName, namespace: tool.namespace }))
    );
    expect(namespaces).toEqual([
      { namespace: "alpha", count: 12 },
      { namespace: "beta", count: 6 }
    ]);

    const descriptors: ToolDescriptor<ToolStatusPayload>[] = listResult.tools.map((tool: AggregatedMcpTool) => ({
      name: tool.qualifiedName,
      namespace: tool.namespace,
      requiresApproval: tool.annotations.readOnlyHint !== true,
      defaultApprovalTitle: `${tool.serverName}/${tool.toolName}`,
      definition: {
        type: "function",
        function: {
          name: tool.qualifiedName,
          description: tool.description,
          parameters: tool.inputSchema
        }
      },
      execute: async (ctx: ToolExecutionContext<ToolStatusPayload>) => {
        const res = (await hub.callTool({
          qualifiedName: tool.qualifiedName,
          arguments: ctx.parsedArgs ?? {}
        })) as { content: Array<{ text?: string }> };
        return { content: String(res.content[0]?.text ?? "") };
      }
    }));

    const sentTools: ChatToolDefinition[][] = [];
    const responses = [
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: "s1",
                    type: "function",
                    function: {
                      name: MCP_TOOL_SEARCH_NAME,
                      arguments: JSON.stringify({ namespace: "beta", query: "beta_01" })
                    }
                  }
                ]
              }
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      ),
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: "c1",
                    type: "function",
                    function: {
                      name: "mcp__beta__beta_01",
                      arguments: JSON.stringify({ msg: "hello" })
                    }
                  }
                ]
              }
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      ),
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: "集成完成" }
            }
          ]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    ];
    let round = 0;
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { tools?: ChatToolDefinition[] };
      sentTools.push(body.tools ?? []);
      return responses[round++]!;
    });

    const approvals: ToolApprovalRequest[] = [];
    const requestApproval = vi.fn(async (req: ToolApprovalRequest) => {
      approvals.push(req);
      return "allow" as const;
    });
    const toolMessages: string[] = [];

    const result = await runToolLoop({
      requestProfile: {
        provider: TEST_PROVIDER,
        stream: false,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "调用 beta_01" }],
      maxToolCalls: 0,
      executeSearch: async () => ({ results: [], platform: "none" }),
      extraTools: descriptors,
      requestApproval,
      onToolTurn: (msgs) => {
        msgs.filter((m) => m.role === "tool").forEach((m) => toolMessages.push(String(m.content)));
      }
    });

    expect(result).toBe("集成完成");
    expect(sentTools[0]?.map((t) => t.function.name)).toEqual([MCP_TOOL_SEARCH_NAME]);
    expect(sentTools[0]?.[0]?.function.description).toContain("alpha (12), beta (6)");
    expect(sentTools[1]?.map((t) => t.function.name)).toEqual([
      MCP_TOOL_SEARCH_NAME,
      "mcp__beta__beta_01"
    ]);
    expect(approvals).toHaveLength(1);
    expect(approvals[0]?.toolName).toBe("mcp__beta__beta_01");
    expect(toolMessages[1]).toBe("called:beta_01:hello");
  });
});
