import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createToolRegistry,
  createTranscriptRangeReader,
  formatTranscriptRangeLabel,
  MAX_TOOL_LOOP_HOPS,
  MAX_TRANSCRIPT_RANGE_CALLS_PER_TURN,
  parseTranscriptRangeArgs,
  parseTranscriptRangeTime,
  READ_TRANSCRIPT_RANGE_TOOL,
  READ_TRANSCRIPT_RANGE_TOOL_NAME,
  readTranscriptRangeFromBody,
  runToolLoop,
  type RequestToolApprovalFn,
  type RunToolLoopInput,
  type ToolApprovalDecision,
  type ToolApprovalRequest,
  type ToolDescriptor,
  type ToolLoopRequestProfile,
  type ToolStatusPayload
} from "../../apps/extension/src/ai/tool-loop.js";
import {
  MAX_TRANSCRIPT_RANGES_PER_CALL,
  parseTranscriptRangeRequest,
  READ_TRANSCRIPT_RANGE_TOOL as CORE_READ_TRANSCRIPT_RANGE_TOOL,
  TRANSCRIPT_RANGE_MAX_CHARS
} from "@biliscript/core/ai/tool-loop";
import type { ChatMessage } from "@biliscript/core/ai/types";
import type { ChatToolDefinition } from "@biliscript/core/ai/protocol-adapter";
import { isAbortedMarkerError } from "@biliscript/core/shared/error-helpers";

const PROVIDER = { baseUrl: "https://api.example.com/v1", model: "test-model", apiKey: "sk-test" };

type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

interface CapturedRequest {
  tools?: ChatToolDefinition[];
  messages: ChatMessage[];
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
        controller.close();
      }
    }),
    { status: 200 }
  );
}

function sseData(delta: unknown, finishReason?: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`;
}

function makeToolCallRound(callId: string, name: string, args: Record<string, unknown>): string[] {
  return [
    sseData({
      tool_calls: [
        {
          index: 0,
          id: callId,
          type: "function",
          function: { name, arguments: JSON.stringify(args) }
        }
      ]
    }),
    sseData({}, "tool_calls")
  ];
}

const FINAL_ROUND = [sseData({ content: "最终回答" }), sseData({}, "stop")];

function createScriptedFetch(rounds: string[][]) {
  const calls: CapturedRequest[] = [];
  const fetchImpl = vi.fn<FetchImpl>(async (_url, init) => {
    calls.push(JSON.parse(String(init?.body ?? "{}")));
    const round = rounds[calls.length - 1] ?? FINAL_ROUND;
    return sseResponse(round);
  });
  return { calls, fetchImpl };
}

function makeBaseInput(
  fetchImpl: FetchImpl,
  overrides: Partial<Omit<RunToolLoopInput, "requestProfile">> & {
    requestProfile?: Partial<ToolLoopRequestProfile>;
  } = {}
): RunToolLoopInput {
  return {
    messages: [
      { role: "system", content: "系统提示词前缀" },
      { role: "user", content: "开始" }
    ],
    maxToolCalls: 5,
    executeSearch: async () => ({ results: [], platform: "Tavily" }),
    ...overrides,
    requestProfile: {
      provider: PROVIDER,
      retryDelayMs: 0,
      includeWebSearchTool: false,
      http: createBrowserHttpStreamPort({ fetchImpl }),
      ...overrides.requestProfile
    }
  };
}

function makeCounterTool(
  name: string,
  options: {
    requiresApproval?: boolean;
    defaultApprovalTitle?: string;
    defaultApprovalSummary?: string;
    resolveApproval?: ToolDescriptor<ToolStatusPayload>["resolveApproval"];
  } = {}
) {
  const executeSpy = vi.fn(async ({ rawArguments }: { rawArguments: string }) => ({
    content: `ok:${name}:${rawArguments}`
  }));
  const descriptor: ToolDescriptor<ToolStatusPayload> = {
    name,
    definition: {
      type: "function",
      function: {
        name,
        description: `测试工具 ${name}`,
        parameters: {
          type: "object",
          properties: {
            step: { type: "number" },
            mode: { type: "string" }
          }
        }
      }
    },
    ...(options.requiresApproval !== undefined ? { requiresApproval: options.requiresApproval } : {}),
    ...(options.defaultApprovalTitle !== undefined ? { defaultApprovalTitle: options.defaultApprovalTitle } : {}),
    ...(options.defaultApprovalSummary !== undefined ? { defaultApprovalSummary: options.defaultApprovalSummary } : {}),
    ...(options.resolveApproval !== undefined ? { resolveApproval: options.resolveApproval } : {}),
    execute: executeSpy
  };
  return { descriptor, executeSpy };
}

function batchRound(...names: string[]): string[] {
  const calls = names.map((name, index) => ({
    index,
    id: `call_${index}`,
    type: "function",
    function: { name, arguments: JSON.stringify({ query: `q${index}` }) }
  }));
  return [sseData({ tool_calls: calls }), sseData({}, "tool_calls")];
}

describe("同一跳中的只读工具", () => {
  it("并行搜索按调用顺序回填引用与回执，超限软拦截，审批前后保持串行", async () => {
    const { calls, fetchImpl } = createScriptedFetch([
      batchRound("web_search", "web_search", "web_search", "save", "fetch_hot_comments")
    ]);
    const { descriptor } = makeCounterTool("save", { requiresApproval: true });
    const order: string[] = [];
    const statuses: string[] = [];
    const onToolTurn = vi.fn();
    await runToolLoop(makeBaseInput(fetchImpl, {
      requestProfile: { includeWebSearchTool: true },
      maxToolCalls: 2,
      executeSearch: vi.fn<RunToolLoopInput["executeSearch"]>()
        .mockImplementationOnce(async () => {
          await Promise.resolve();
          order.push("first");
          return { results: [{ title: "甲", url: "https://a.example", snippet: "甲" }], platform: "test" };
        })
        .mockImplementationOnce(async () => {
          order.push("second");
          return { results: [{ title: "乙", url: "https://b.example", snippet: "乙" }], platform: "test" };
        }),
      extraTools: [descriptor],
      requestApproval: async () => {
        order.push("approve");
        return "allow";
      },
      fetchHotComments: async () => {
        order.push("comments");
        return [];
      },
      onToolStatus: (event) => statuses.push(`${event.status}:${event.query}`),
      onToolTurn
    }));

    expect(order).toEqual(["second", "first", "approve", "comments"]);
    expect(statuses).toEqual(["searching:q0", "searching:q1", "done:q0", "done:q1"]);
    const receipts = calls[1].messages.filter((message) => message.role === "tool");
    expect(receipts.map((message) => message.tool_call_id)).toEqual(["call_0", "call_1", "call_2", "call_3", "call_4"]);
    expect(receipts[0].content).toContain("甲");
    expect(receipts[1].content).toContain("乙");
    expect(receipts[2].content).toContain("上限");
    expect(onToolTurn.mock.calls[0][0].slice(1)).toEqual(receipts);
  });

  it("中止后忽略未响应取消的网络结果，不回填工具消息或继续下一跳", async () => {
    const { calls, fetchImpl } = createScriptedFetch([batchRound("web_search", "web_search")]);
    const controller = new AbortController();
    const statuses: string[] = [];
    const onToolTurn = vi.fn();
    const run = runToolLoop(makeBaseInput(fetchImpl, {
      requestProfile: { includeWebSearchTool: true, signal: controller.signal },
      executeSearch: async () => {
        await Promise.resolve();
        controller.abort();
        return { results: [], platform: "test" };
      },
      onToolStatus: (event) => statuses.push(event.status),
      onToolTurn
    }));
    await expect(run).rejects.toMatchObject({ aborted: true });
    expect(statuses).toEqual(["searching", "searching"]);
    expect(onToolTurn).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });
});

describe("工具注册表与 8 跳工具循环不变量", () => {
  it("默认 8 跳上限允许连续 8 跳工具执行，且全部请求体 tools 与顶层 system 逐字节一致", async () => {
    expect(MAX_TOOL_LOOP_HOPS).toBe(8);
    const { descriptor, executeSpy } = makeCounterTool("probe_step");
    const rounds = Array.from({ length: 8 }, (_, idx) =>
      makeToolCallRound(`hop_${idx + 1}`, "probe_step", { step: idx + 1 })
    );
    const { calls, fetchImpl } = createScriptedFetch([...rounds, FINAL_ROUND]);

    await runToolLoop(makeBaseInput(fetchImpl, { extraTools: [descriptor] }));

    expect(executeSpy).toHaveBeenCalledTimes(8);
    expect(calls).toHaveLength(9);
    const expectedToolsJson = JSON.stringify(calls[0]!.tools);
    const expectedSystemJson = JSON.stringify(calls[0]!.messages[0]);
    expect(calls.every((req) => JSON.stringify(req.tools) === expectedToolsJson)).toBe(true);
    expect(calls.every((req) => JSON.stringify(req.messages[0]) === expectedSystemJson)).toBe(true);
    expect(calls.every((req) => req.messages.filter((m) => m.role === "system").length === 1)).toBe(true);
  });

  it("第 9 跳触发 role: tool 软拦截：不执行工具、不改写 tools 声明、不插入 system 消息，允许模型收尾", async () => {
    const { descriptor, executeSpy } = makeCounterTool("probe_step");
    const rounds = Array.from({ length: 9 }, (_, idx) =>
      makeToolCallRound(`hop_${idx + 1}`, "probe_step", { step: idx + 1 })
    );
    const { calls, fetchImpl } = createScriptedFetch([...rounds, FINAL_ROUND]);

    await runToolLoop(makeBaseInput(fetchImpl, { extraTools: [descriptor] }));

    expect(executeSpy).toHaveBeenCalledTimes(8);
    expect(calls).toHaveLength(10);
    const expectedToolsJson = JSON.stringify(calls[0]!.tools);
    expect(calls.every((req) => JSON.stringify(req.tools) === expectedToolsJson)).toBe(true);
    expect(calls.every((req) => req.messages.filter((m) => m.role === "system").length === 1)).toBe(true);
    const ninthToolReceipt = calls[9]!.messages.find(
      (m) => m.role === "tool" && m.tool_call_id === "hop_9"
    );
    expect(ninthToolReceipt?.content).toContain("8 跳");
  });

  it("模型无视软拦截继续发第 10 跳时安全收口，不死循环", async () => {
    const { descriptor, executeSpy } = makeCounterTool("probe_step");
    const rounds = Array.from({ length: 12 }, (_, idx) =>
      makeToolCallRound(`hop_${idx + 1}`, "probe_step", { step: idx + 1 })
    );
    const { calls, fetchImpl } = createScriptedFetch(rounds);

    const res = await runToolLoop(makeBaseInput(fetchImpl, { extraTools: [descriptor] }));

    expect(executeSpy).toHaveBeenCalledTimes(8);
    expect(calls).toHaveLength(10);
    expect(res).toEqual({ done: true, finishReason: "tool_calls" });
  });

  it("createToolRegistry 校验名称一致性并按注册顺序导出定义", () => {
    const toolA = makeCounterTool("tool_a").descriptor;
    const toolB = makeCounterTool("tool_b").descriptor;
    const registry = createToolRegistry([toolA, toolB]);

    expect(registry.names()).toEqual(["tool_a", "tool_b"]);
    expect(registry.definitions().map((d) => d.function.name)).toEqual(["tool_a", "tool_b"]);
    expect(registry.has("tool_a")).toBe(true);
    expect(registry.get("tool_b")).toBe(toolB);
    expect(() =>
      registry.register({
        ...toolA,
        name: "mismatch_name"
      })
    ).toThrow("不一致");
  });
});

describe("内联审批门控三分支、会话记忆与挂起中断", () => {
  it("允许（allow）：单次放行，同一轮二次调用同类工具再次请求审批", async () => {
    const { descriptor, executeSpy } = makeCounterTool("write_local_file", {
      requiresApproval: true,
      defaultApprovalTitle: "写入本地文件",
      defaultApprovalSummary: "覆盖导出本地 Markdown 文件"
    });
    const { calls, fetchImpl } = createScriptedFetch([
      makeToolCallRound("c1", "write_local_file", { step: 1 }),
      makeToolCallRound("c2", "write_local_file", { step: 2 }),
      FINAL_ROUND
    ]);
    const approvals: ToolApprovalRequest[] = [];
    const onApprovalPause = vi.fn();
    const onApprovalResume = vi.fn();
    const requestApproval = vi.fn<RequestToolApprovalFn>(async (req) => {
      approvals.push(req);
      return "allow";
    });

    await runToolLoop(
      makeBaseInput(fetchImpl, {
        extraTools: [descriptor],
        requestApproval,
        onApprovalPause,
        onApprovalResume
      })
    );

    expect(approvals).toHaveLength(2);
    expect(approvals[0]).toMatchObject({
      callId: "c1",
      toolName: "write_local_file",
      approvalKey: "write_local_file",
      title: "写入本地文件"
    });
    expect(executeSpy).toHaveBeenCalledTimes(2);
    expect(onApprovalPause).toHaveBeenCalledTimes(2);
    expect(onApprovalResume).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(3);
  });

  it("本会话始终允许（allow-session）：同会话后续跳与后续轮次免批直跑，清空会话集后重新要求审批", async () => {
    const { descriptor, executeSpy } = makeCounterTool("write_local_file", {
      requiresApproval: true,
      defaultApprovalTitle: "写入本地文件"
    });
    const sessionApprovedKeys = new Set<string>();
    const requestApproval = vi.fn<RequestToolApprovalFn>(async () => "allow-session");

    const turn1 = createScriptedFetch([
      makeToolCallRound("c1", "write_local_file", { step: 1 }),
      makeToolCallRound("c2", "write_local_file", { step: 2 }),
      FINAL_ROUND
    ]);
    await runToolLoop(
      makeBaseInput(turn1.fetchImpl, {
        extraTools: [descriptor],
        requestApproval,
        sessionApprovedKeys
      })
    );

    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(executeSpy).toHaveBeenCalledTimes(2);
    expect(sessionApprovedKeys.has("write_local_file")).toBe(true);

    const turn2 = createScriptedFetch([
      makeToolCallRound("c3", "write_local_file", { step: 3 }),
      FINAL_ROUND
    ]);
    await runToolLoop(
      makeBaseInput(turn2.fetchImpl, {
        extraTools: [descriptor],
        requestApproval,
        sessionApprovedKeys
      })
    );

    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(executeSpy).toHaveBeenCalledTimes(3);

    sessionApprovedKeys.clear();
    const turn3 = createScriptedFetch([
      makeToolCallRound("c4", "write_local_file", { step: 4 }),
      FINAL_ROUND
    ]);
    await runToolLoop(
      makeBaseInput(turn3.fetchImpl, {
        extraTools: [descriptor],
        requestApproval,
        sessionApprovedKeys
      })
    );

    expect(requestApproval).toHaveBeenCalledTimes(2);
    expect(executeSpy).toHaveBeenCalledTimes(4);
  });

  it("拒绝（deny）：不执行工具，向模型回传明确 role: tool 拒绝回执并正常收尾", async () => {
    const { descriptor, executeSpy } = makeCounterTool("mcp_delete_note", {
      requiresApproval: true,
      defaultApprovalTitle: "删除外部笔记"
    });
    const { calls, fetchImpl } = createScriptedFetch([
      makeToolCallRound("deny_1", "mcp_delete_note", { step: 1 }),
      FINAL_ROUND
    ]);
    const requestApproval = vi.fn<RequestToolApprovalFn>(async () => "deny");

    const res = await runToolLoop(
      makeBaseInput(fetchImpl, {
        extraTools: [descriptor],
        requestApproval
      })
    );

    expect(executeSpy).not.toHaveBeenCalled();
    expect(res).toEqual({ done: true, finishReason: "stop" });
    const toolReceipt = calls[1]!.messages.find((m) => m.role === "tool" && m.tool_call_id === "deny_1");
    expect(toolReceipt?.content).toContain("拒绝");
    expect(toolReceipt?.content).toContain("mcp_delete_note");
  });

  it("动态 resolveApproval 支持同工具按子动作区分免批只读与需批写操作", async () => {
    const { descriptor, executeSpy } = makeCounterTool("manage_video_notes", {
      resolveApproval: ({ parsedArgs }) =>
        parsedArgs?.mode === "export_disk"
          ? {
              toolName: "manage_video_notes",
              approvalKey: "manage_video_notes:export_disk",
              title: "导出覆盖本地文件",
              summary: "将笔记写入本地磁盘",
              riskLevel: "high"
            }
          : null
    });
    const { fetchImpl } = createScriptedFetch([
      makeToolCallRound("draft_1", "manage_video_notes", { mode: "edit_draft" }),
      makeToolCallRound("export_1", "manage_video_notes", { mode: "export_disk" }),
      FINAL_ROUND
    ]);
    const requested: ToolApprovalRequest[] = [];
    const requestApproval: RequestToolApprovalFn = async (req) => {
      requested.push(req);
      return "allow";
    };

    await runToolLoop(
      makeBaseInput(fetchImpl, {
        extraTools: [descriptor],
        requestApproval
      })
    );

    expect(executeSpy).toHaveBeenCalledTimes(2);
    expect(requested).toHaveLength(1);
    expect(requested[0]?.approvalKey).toBe("manage_video_notes:export_disk");
    expect(requested[0]?.riskLevel).toBe("high");
  });

  it("挂起等待审批期间触发 abort 立即退出且不执行工具", async () => {
    const { descriptor, executeSpy } = makeCounterTool("danger_op", { requiresApproval: true });
    const { fetchImpl } = createScriptedFetch([
      makeToolCallRound("abort_1", "danger_op", { step: 1 })
    ]);
    const controller = new AbortController();
    const requestApproval: RequestToolApprovalFn = (_req, sig) =>
      new Promise<ToolApprovalDecision>((_resolve, reject) => {
        sig?.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
        queueMicrotask(() => controller.abort());
      });

    let caught: unknown;
    try {
      await runToolLoop(
        makeBaseInput(fetchImpl, {
          extraTools: [descriptor],
          requestApproval,
          requestProfile: { signal: controller.signal }
        })
      );
    } catch (error) {
      caught = error;
    }

    expect(executeSpy).not.toHaveBeenCalled();
    expect(isAbortedMarkerError(caught) || (caught instanceof Error && caught.name === "AbortError")).toBe(true);
  });

  it("未提供交互式 requestApproval 时需审批工具默认安全拒绝（fail-closed）", async () => {
    const { descriptor, executeSpy } = makeCounterTool("danger_op", { requiresApproval: true });
    const { calls, fetchImpl } = createScriptedFetch([
      makeToolCallRound("fc_1", "danger_op", { step: 1 }),
      FINAL_ROUND
    ]);

    await runToolLoop(makeBaseInput(fetchImpl, { extraTools: [descriptor] }));

    expect(executeSpy).not.toHaveBeenCalled();
    const receipt = calls[1]!.messages.find((m) => m.role === "tool" && m.tool_call_id === "fc_1");
    expect(receipt?.content).toContain("拒绝执行");
  });
});

describe("当前视频区间逐字稿精读工具 read_transcript_range", () => {
  const SAMPLE_BODY = [
    { from: 0, to: 10, content: "开场引入主题" },
    { from: 120, to: 128, content: "公式推导第一步：令损失函数 L 等于均方误差" },
    { from: 128, to: 136, content: "第二步对权重矩阵 W 求偏导得到梯度表达式" },
    { from: 136, to: 145, content: "第三步引入学习率 eta 并做动量更新" },
    { from: 240, to: 250, content: "代码参数 batch_size 设为 64，warmup_steps 为 500" },
    { from: 3720, to: 3730, content: "一小时零两分处的总结结论" }
  ];

  it("时间参数解析兼容秒数、数字字符串、mm:ss 与 hh:mm:ss，并拦截非法区间", () => {
    expect(parseTranscriptRangeTime(120)).toBe(120);
    expect(parseTranscriptRangeTime("120.5")).toBe(120.5);
    expect(parseTranscriptRangeTime("02:00")).toBe(120);
    expect(parseTranscriptRangeTime("01:02:03")).toBe(3723);
    expect(parseTranscriptRangeTime(-1)).toBeNull();
    expect(parseTranscriptRangeTime("01:99")).toBeNull();
    expect(parseTranscriptRangeTime("abc")).toBeNull();

    expect(parseTranscriptRangeArgs('{"from":"02:00","to":"04:00"}')).toEqual({ from: 120, to: 240 });
    expect(parseTranscriptRangeArgs('{"from":120,"to":"01:02:00"}')).toEqual({ from: 120, to: 3720 });
    expect(() => parseTranscriptRangeArgs('{"from":200,"to":100}')).toThrow("to 不能小于 from");
    expect(() => parseTranscriptRangeArgs('{"from":"bad","to":10}')).toThrow("from");
    expect(() => parseTranscriptRangeArgs("not-json")).toThrow("JSON");
    expect(formatTranscriptRangeLabel(120, 240)).toBe("02:00–04:00");
    expect(formatTranscriptRangeLabel(120, 3720)).toBe("0:02:00–1:02:00");
  });

  it("按区间精确命中字幕行，无命中时返回可用区间提示", () => {
    const hit = readTranscriptRangeFromBody(SAMPLE_BODY, { from: 120, to: 145 });
    expect(hit.totalMatched).toBe(3);
    expect(hit.returnedCount).toBe(3);
    expect(hit.truncated).toBe(false);
    expect(hit.rangeLabel).toBe("02:00–02:25");
    expect(hit.content).toContain("[02:00] 公式推导第一步");
    expect(hit.content).toContain("[02:16] 第三步引入学习率");
    expect(hit.content).not.toContain("开场引入主题");

    const empty = readTranscriptRangeFromBody(SAMPLE_BODY, { from: 500, to: 600 });
    expect(empty.totalMatched).toBe(0);
    expect(empty.content).toContain("暂无字幕内容");
    expect(empty.content).toContain("0:00:00–1:02:10");
  });

  it("超长区间按安全字幕行边界截断，绝不断行，并提示准确续读区间", () => {
    const denseBody = Array.from({ length: 12 }, (_, idx) => ({
      from: 60 + idx * 10,
      to: 70 + idx * 10,
      content: `第${idx + 1}条完整字幕推导内容_${"A".repeat(36)}`
    }));

    const result = readTranscriptRangeFromBody(denseBody, { from: 60, to: 180 }, { maxChars: 360 });

    expect(result.truncated).toBe(true);
    expect(result.returnedCount).toBeGreaterThan(0);
    expect(result.returnedCount).toBeLessThan(12);
    expect(result.content.length).toBeLessThanOrEqual(360);
    const returnedLines = result.content
      .split("\n")
      .filter((line) => line.startsWith("[0"));
    expect(returnedLines).toHaveLength(result.returnedCount);
    expect(returnedLines.every((line) => line.endsWith("A".repeat(36)))).toBe(true);
    expect(result.nextFrom).toBe(60 + result.returnedCount * 10);
    expect(result.content).toContain(`from=${result.nextFrom}`);
    expect(result.content).toContain("to=180");
    expect(result.content).toContain(READ_TRANSCRIPT_RANGE_TOOL_NAME);
  });

  it("在 runToolLoop 中默认免批执行、回传思维链区间状态条，超出 2 次调用由 role: tool 软拦截", async () => {
    expect(MAX_TRANSCRIPT_RANGE_CALLS_PER_TURN).toBe(2);
    expect(READ_TRANSCRIPT_RANGE_TOOL.function.name).toBe("read_transcript_range");

    const statuses: ToolStatusPayload[] = [];
    const requestApproval = vi.fn<RequestToolApprovalFn>(async () => "deny");
    const { calls, fetchImpl } = createScriptedFetch([
      makeToolCallRound("tr_1", "read_transcript_range", { from: "02:00", to: "02:25" }),
      makeToolCallRound("tr_2", "read_transcript_range", { from: 240, to: 250 }),
      makeToolCallRound("tr_3", "read_transcript_range", { from: 0, to: 10 }),
      FINAL_ROUND
    ]);

    await runToolLoop(
      makeBaseInput(fetchImpl, {
        readTranscriptRange: createTranscriptRangeReader(SAMPLE_BODY),
        requestApproval,
        onToolStatus: (payload) => statuses.push(payload)
      })
    );

    expect(requestApproval).not.toHaveBeenCalled();
    expect(calls[0]!.tools?.map((t) => t.function.name)).toEqual(["read_transcript_range"]);
    const expectedToolsJson = JSON.stringify(calls[0]!.tools);
    expect(calls.every((req) => JSON.stringify(req.tools) === expectedToolsJson)).toBe(true);

    expect(statuses).toEqual([
      {
        tool: "read_transcript_range",
        status: "searching",
        query: "02:00–02:25",
        callId: "tr_1",
        from: 120,
        to: 145
      },
      {
        tool: "read_transcript_range",
        status: "done",
        query: "02:00–02:25",
        callId: "tr_1",
        from: 120,
        to: 145,
        resultCount: 3,
        truncated: false
      },
      {
        tool: "read_transcript_range",
        status: "searching",
        query: "04:00–04:10",
        callId: "tr_2",
        from: 240,
        to: 250
      },
      {
        tool: "read_transcript_range",
        status: "done",
        query: "04:00–04:10",
        callId: "tr_2",
        from: 240,
        to: 250,
        resultCount: 1,
        truncated: false
      }
    ]);

    const firstReceipt = calls[1]!.messages.find((m) => m.role === "tool" && m.tool_call_id === "tr_1");
    expect(firstReceipt?.content).toContain("公式推导第一步");
    const thirdReceipt = calls[3]!.messages.find((m) => m.role === "tool" && m.tool_call_id === "tr_3");
    expect(thirdReceipt?.content).toContain("上限（2 次）");
  });

  it("ranges 批量校验拦截超限、空数组、非法项及与 from/to 混传", () => {
    expect(MAX_TRANSCRIPT_RANGES_PER_CALL).toBe(4);
    expect(CORE_READ_TRANSCRIPT_RANGE_TOOL.function.parameters).not.toHaveProperty("required");

    expect(
      parseTranscriptRangeRequest(
        JSON.stringify({
          ranges: [
            { from: "00:00", to: "00:10" },
            { from: 120, to: 145 }
          ],
          keyword: " 梯度  ETA ",
          video: "BV1test"
        })
      )
    ).toEqual({
      ranges: [
        { from: 0, to: 10 },
        { from: 120, to: 145 }
      ],
      isBatch: true,
      keyword: "梯度 ETA",
      video: "BV1test"
    });

    expect(() => parseTranscriptRangeRequest(JSON.stringify({ ranges: [] }))).toThrow("不能为空");
    expect(() =>
      parseTranscriptRangeRequest(
        JSON.stringify({
          ranges: [
            { from: 0, to: 10 },
            { from: 10, to: 20 },
            { from: 20, to: 30 },
            { from: 30, to: 40 },
            { from: 40, to: 50 }
          ]
        })
      )
    ).toThrow("最多支持 4 个区间");
    expect(() => parseTranscriptRangeRequest(JSON.stringify({ ranges: "00:00-01:00" }))).toThrow("数组");
    expect(() => parseTranscriptRangeRequest(JSON.stringify({ ranges: [null] }))).toThrow("ranges[0]");
    expect(() => parseTranscriptRangeRequest(JSON.stringify({ ranges: [{ from: 50, to: 10 }] }))).toThrow("ranges[0]: to 不能小于 from");
    expect(() => parseTranscriptRangeRequest(JSON.stringify({ ranges: [{ from: "bad", to: 10 }] }))).toThrow("ranges[0]: from");
    expect(() => parseTranscriptRangeRequest(JSON.stringify({ from: 0, to: 10, ranges: [{ from: 0, to: 10 }] }))).toThrow("不要同时传入");
    expect(() => parseTranscriptRangeRequest(JSON.stringify({ from: 0, to: 10, keyword: 123 }))).toThrow("keyword 必须是字符串");
    expect(() => parseTranscriptRangeRequest(JSON.stringify({ from: 0, to: 10, keyword: "a".repeat(121) }))).toThrow("120");
  });

  it("keyword 本地过滤支持不区分大小写多词 OR、附带前后 1 行上下文、统计命中数并在截断提示中保留", () => {
    const body = [
      { from: 0, to: 10, content: "无关开场" },
      { from: 10, to: 20, content: "损失函数定义" },
      { from: 20, to: 30, content: "关键公式：Batch_Size 设为 64" },
      { from: 30, to: 40, content: "紧随其后的补充说明" },
      { from: 40, to: 50, content: "中间跳过段一" },
      { from: 50, to: 60, content: "中间跳过段二" },
      { from: 60, to: 70, content: "动量更新前一行" },
      { from: 70, to: 80, content: "引入学习率 ETA 调节" },
      { from: 80, to: 90, content: "结尾收束" }
    ];

    const hit = readTranscriptRangeFromBody(body, { from: 0, to: 90, keyword: "batch_size eta" });
    expect(hit.keywordHitCount).toBe(2);
    expect(hit.totalInRange).toBe(9);
    expect(hit.totalMatched).toBe(6);
    expect(hit.returnedCount).toBe(6);
    expect(hit.truncated).toBe(false);
    expect(hit.content).toContain("关键词「batch_size eta」命中 2/9 条");
    expect(hit.content).toContain("[00:10] 损失函数定义");
    expect(hit.content).toContain("[00:20] 关键公式：Batch_Size 设为 64");
    expect(hit.content).toContain("[00:30] 紧随其后的补充说明");
    expect(hit.content).toContain("\n...\n");
    expect(hit.content).toContain("[01:00] 动量更新前一行");
    expect(hit.content).toContain("[01:10] 引入学习率 ETA 调节");
    expect(hit.content).toContain("[01:20] 结尾收束");
    expect(hit.content).not.toContain("中间跳过段一");
    expect(hit.content).not.toContain("无关开场");

    const miss = readTranscriptRangeFromBody(body, { from: 0, to: 90, keyword: "不存在词" });
    expect(miss.keywordHitCount).toBe(0);
    expect(miss.totalInRange).toBe(9);
    expect(miss.returnedCount).toBe(0);
    expect(miss.content).toContain("命中 0/9 条字幕");

    const dense = Array.from({ length: 12 }, (_, idx) => ({
      from: 60 + idx * 10,
      to: 70 + idx * 10,
      content: `命中词ALPHA 第${idx + 1}条 ${"X".repeat(36)}`
    }));
    const truncated = readTranscriptRangeFromBody(dense, { from: 60, to: 180, keyword: "alpha" }, { maxChars: 380 });
    expect(truncated.truncated).toBe(true);
    expect(truncated.content.length).toBeLessThanOrEqual(380);
    expect(truncated.content).toContain('keyword="alpha"');
  });

  it("runToolLoop 批量读取 4 个区间仅消耗 1 次调用配额，均分预算且总长严格不超过 6000 字符", async () => {
    const longBody = Array.from({ length: 160 }, (_, idx) => ({
      from: idx * 5,
      to: idx * 5 + 5,
      content: `第${idx + 1}条长逐字稿推导记录_${"B".repeat(55)}`
    }));
    const statuses: ToolStatusPayload[] = [];
    const { calls, fetchImpl } = createScriptedFetch([
      makeToolCallRound("batch_1", "read_transcript_range", {
        ranges: [
          { from: 0, to: 200 },
          { from: 200, to: 400 },
          { from: 400, to: 600 },
          { from: 600, to: 615 }
        ]
      }),
      makeToolCallRound("batch_invalid", "read_transcript_range", {
        ranges: [
          { from: 0, to: 10 },
          { from: 10, to: 20 },
          { from: 20, to: 30 },
          { from: 30, to: 40 },
          { from: 40, to: 50 }
        ]
      }),
      makeToolCallRound("single_after", "read_transcript_range", { from: 600, to: 610 }),
      FINAL_ROUND
    ]);

    await runToolLoop(
      makeBaseInput(fetchImpl, {
        readTranscriptRange: createTranscriptRangeReader(longBody),
        onToolStatus: (payload) => statuses.push(payload)
      })
    );

    const batchReceipt = String(calls[1]!.messages.find((m) => m.role === "tool" && m.tool_call_id === "batch_1")?.content ?? "");
    expect(batchReceipt.length).toBeLessThanOrEqual(TRANSCRIPT_RANGE_MAX_CHARS);
    expect(batchReceipt).toContain("区间 00:00–03:20");
    expect(batchReceipt).toContain("区间 03:20–06:40");
    expect(batchReceipt).toContain("区间 06:40–10:00");
    expect(batchReceipt).toContain("区间 10:00–10:15");
    expect(batchReceipt).toContain("已按字幕行边界截断");
    expect(batchReceipt).toMatch(/from=\d+（\d{2}:\d{2}）, to=200（03:20）/);
    expect(batchReceipt).toMatch(/from=\d+（\d{2}:\d{2}）, to=400（06:40）/);
    expect(batchReceipt).toMatch(/from=\d+（\d{2}:\d{2}）, to=600（10:00）/);
    expect(batchReceipt).toContain("[本段未截断]");

    const invalidReceipt = String(calls[2]!.messages.find((m) => m.role === "tool" && m.tool_call_id === "batch_invalid")?.content ?? "");
    expect(invalidReceipt).toContain("最多支持 4 个区间");

    const singleAfterReceipt = String(calls[3]!.messages.find((m) => m.role === "tool" && m.tool_call_id === "single_after")?.content ?? "");
    expect(singleAfterReceipt).toContain("区间 10:00–10:10");
    expect(statuses.some((s) => s.tool === "read_transcript_range" && s.callId === "batch_1" && s.status === "done" && s.truncated === true)).toBe(true);
  });

  it("自定义 readTranscriptRange 忽略 options.maxChars 时批量输出仍严格截断在 6000 字符内", async () => {
    const oversizedText = Array.from({ length: 80 }, (_, idx) => `[00:${String(idx % 60).padStart(2, "0")}] 超长内容_${"Z".repeat(45)}`).join("\n");
    const { calls, fetchImpl } = createScriptedFetch([
      makeToolCallRound("custom_batch", "read_transcript_range", {
        ranges: [
          { from: 0, to: 100 },
          { from: 100, to: 200 },
          { from: 200, to: 300 },
          { from: 300, to: 400 }
        ]
      }),
      FINAL_ROUND
    ]);

    await runToolLoop(
      makeBaseInput(fetchImpl, {
        readTranscriptRange: async (range) => ({
          from: range.from,
          to: range.to,
          rangeLabel: formatTranscriptRangeLabel(range.from, range.to),
          totalMatched: 80,
          returnedCount: 80,
          truncated: false,
          content: `头部\n${oversizedText}`
        })
      })
    );

    const receipt = String(calls[1]!.messages.find((m) => m.role === "tool" && m.tool_call_id === "custom_batch")?.content ?? "");
    expect(receipt.length).toBeLessThanOrEqual(TRANSCRIPT_RANGE_MAX_CHARS);
    expect(receipt).toContain("超出批量预算上限");
  });

  it("runToolLoop 支持单区间数组 ranges 及 ranges + keyword 组合过滤", async () => {
    const body = [
      { from: 0, to: 10, content: "开场说明" },
      { from: 10, to: 20, content: "Alpha 关键点" },
      { from: 20, to: 30, content: "后文补充" },
      { from: 100, to: 110, content: "无关段落" },
      { from: 110, to: 120, content: "Beta 结论" }
    ];
    const { calls, fetchImpl } = createScriptedFetch([
      makeToolCallRound("combo_1", "read_transcript_range", {
        ranges: [
          { from: 0, to: 40 },
          { from: 100, to: 120 }
        ],
        keyword: "  alpha   beta  "
      }),
      makeToolCallRound("single_arr", "read_transcript_range", {
        ranges: [{ from: 100, to: 120 }]
      }),
      FINAL_ROUND
    ]);

    await runToolLoop(
      makeBaseInput(fetchImpl, {
        readTranscriptRange: createTranscriptRangeReader(body)
      })
    );

    const comboReceipt = String(calls[1]!.messages.find((m) => m.role === "tool" && m.tool_call_id === "combo_1")?.content ?? "");
    expect(comboReceipt).toContain("关键词「alpha beta」命中 1/3 条");
    expect(comboReceipt).toContain("Alpha 关键点");
    expect(comboReceipt).toContain("Beta 结论");
    expect(comboReceipt).not.toContain("无效");

    const singleArrReceipt = String(calls[2]!.messages.find((m) => m.role === "tool" && m.tool_call_id === "single_arr")?.content ?? "");
    expect(singleArrReceipt).toContain("区间 01:40–02:00");
    expect(singleArrReceipt).toContain("[本段未截断]");
  });
});
