import { describe, expect, it, vi } from "vitest";
import type { OpenVideoInput, OpenVideoResult } from "../../apps/extension/src/agent-bridge/open-video.js";
import {
  createOpenVideoToolDescriptor,
  MAX_OPEN_VIDEO_CALLS_PER_TURN,
  OPEN_VIDEO_TOOL_NAME
} from "../../apps/extension/src/ai/open-video-tool.js";
import type { ToolStatusPayload } from "../../apps/extension/src/ai/tool-loop.js";

function makeExecContext(
  parsedArgs: Record<string, unknown> | null,
  statuses: ToolStatusPayload[],
  callId = "call-1"
) {
  const rawArguments = JSON.stringify(parsedArgs ?? {});
  return {
    call: {
      id: callId,
      type: "function" as const,
      function: {
        name: OPEN_VIDEO_TOOL_NAME,
        arguments: rawArguments
      }
    },
    rawArguments,
    parsedArgs,
    hopIndex: 0,
    emitNotice: () => {},
    emitStatus: (payload: ToolStatusPayload) => {
      statuses.push(payload);
    }
  };
}

describe("open_video AI tool descriptor", () => {
  it("runs without approval, emits searching/done status capsules, and formats result", async () => {
    const statuses: ToolStatusPayload[] = [];
    const execute = vi.fn(async (input: OpenVideoInput): Promise<OpenVideoResult> => ({
      site: "bilibili",
      videoId: "BV1xx411c7mD",
      url: `https://www.bilibili.com/video/BV1xx411c7mD?t=${typeof input.time === "number" ? input.time : 90}`,
      tabId: 42,
      windowId: 1,
      reusedExistingTab: true,
      seekAppliedInPage: true,
      active: input.active !== false
    }));

    const descriptor = createOpenVideoToolDescriptor({ execute });
    expect(descriptor.name).toBe(OPEN_VIDEO_TOOL_NAME);
    expect(descriptor.requiresApproval).toBe(false);

    const outcome = await descriptor.execute(
      makeExecContext({ video: "BV1xx411c7mD", time: "01:30", active: true }, statuses)
    );

    expect(execute).toHaveBeenCalledWith({ video: "BV1xx411c7mD", time: 90, active: true });
    expect(outcome.content).toContain("已复用现有标签页");
    expect(outcome.content).toContain("BV1xx411c7mD");
    expect(outcome.content).toContain("页内无刷新跳转");
    expect(statuses).toEqual([
      {
        tool: "custom_tool",
        toolName: OPEN_VIDEO_TOOL_NAME,
        label: "打开视频",
        status: "searching",
        query: "BV1xx411c7mD · 1:30",
        callId: "call-1"
      },
      {
        tool: "custom_tool",
        toolName: OPEN_VIDEO_TOOL_NAME,
        label: "打开视频",
        status: "done",
        query: "BV1xx411c7mD · 1:30",
        callId: "call-1"
      }
    ]);
  });

  it("emits failed status capsule and returns readable error when execute rejects", async () => {
    const statuses: ToolStatusPayload[] = [];
    const execute = vi.fn(async (): Promise<OpenVideoResult> => {
      throw new Error("仅支持打开 B 站与 YouTube 视频页");
    });

    const descriptor = createOpenVideoToolDescriptor({ execute });
    const outcome = await descriptor.execute(
      makeExecContext({ video: "https://example.com" }, statuses, "call-err")
    );

    expect(outcome.content).toContain("打开视频失败");
    expect(outcome.content).toContain("仅支持打开 B 站与 YouTube 视频页");
    expect(statuses.map((s) => s.status)).toEqual(["searching", "failed"]);
  });

  it("enforces hard per-turn limit of 3 calls and returns readable rate-limit message on 4th call", async () => {
    const statuses: ToolStatusPayload[] = [];
    const execute = vi.fn(async (input: OpenVideoInput): Promise<OpenVideoResult> => ({
      site: "youtube",
      videoId: input.video,
      url: `https://www.youtube.com/watch?v=${input.video}`,
      tabId: 100,
      reusedExistingTab: false,
      seekAppliedInPage: false,
      active: true
    }));

    const descriptor = createOpenVideoToolDescriptor({ execute });
    expect(MAX_OPEN_VIDEO_CALLS_PER_TURN).toBe(3);

    for (let i = 1; i <= 3; i += 1) {
      const outcome = await descriptor.execute(
        makeExecContext({ video: `dQw4w9WgXc${i}` }, statuses, `call-${i}`)
      );
      expect(outcome.content).toContain("已新建标签页");
    }

    const fourthOutcome = await descriptor.execute(
      makeExecContext({ video: "dQw4w9WgXc4" }, statuses, "call-4")
    );

    expect(execute).toHaveBeenCalledTimes(3);
    expect(fourthOutcome.content).toContain("上限");
    expect(fourthOutcome.content).toContain("3");
    expect(statuses).toHaveLength(6);
  });

  it("rejects invalid arguments without consuming turn quota", async () => {
    const statuses: ToolStatusPayload[] = [];
    const execute = vi.fn(async (): Promise<OpenVideoResult> => ({
      site: "bilibili",
      videoId: "BV1xx411c7mD",
      url: "https://www.bilibili.com/video/BV1xx411c7mD",
      tabId: 1,
      reusedExistingTab: false,
      seekAppliedInPage: false,
      active: true
    }));

    const descriptor = createOpenVideoToolDescriptor({ execute });
    expect((await descriptor.execute(makeExecContext({ video: "" }, statuses))).content).toContain("参数无效");
    expect((await descriptor.execute(makeExecContext({ video: "BV1xx411c7mD", page: 0 }, statuses))).content).toContain("参数无效");
    expect((await descriptor.execute(makeExecContext({ video: "BV1xx411c7mD", time: "12:99" }, statuses))).content).toContain("参数无效");
    expect((await descriptor.execute(makeExecContext({ video: "BV1xx411c7mD", active: "true" }, statuses))).content).toContain("参数无效");
    expect(execute).not.toHaveBeenCalled();
    expect(statuses).toEqual([]);
  });
});
