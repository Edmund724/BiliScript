import { describe, expect, it, vi } from "vitest";
import {
  CONTROL_VIDEO_PLAYER_TOOL_NAME,
  formatPlayerCommandSummary,
  formatPlayerRangeLabel,
  getSitePlaybackRateBounds,
  isVideoPlayerControlCommand,
  isVideoPlayerControlResult,
  parseControlVideoPlayerArgs,
  parsePlayerTimestamp
} from "../../apps/extension/src/shared/video-player-control.js";
import {
  CONTROL_VIDEO_PLAYER_TOOL,
  createControlVideoPlayerToolDescriptor,
  type ControlVideoPlayerToolStatus
} from "../../apps/extension/src/ai/player-control-tool.js";
import { runToolLoop, type ToolStatusPayload } from "../../apps/extension/src/ai/tool-loop.js";

describe("control_video_player 参数解析与双站倍速边界", () => {
  it("支持秒数、mm:ss 与 hh:mm:ss 时间解析并拒绝非法时间格式", () => {
    expect(parsePlayerTimestamp(95)).toBe(95);
    expect(parsePlayerTimestamp("95.5")).toBe(95.5);
    expect(parsePlayerTimestamp("01:35")).toBe(95);
    expect(parsePlayerTimestamp("1:02:05")).toBe(3725);
    expect(parsePlayerTimestamp("01:20.5")).toBe(80.5);

    expect(parsePlayerTimestamp(-1)).toBeNull();
    expect(parsePlayerTimestamp("-00:10")).toBeNull();
    expect(parsePlayerTimestamp("01:60")).toBeNull();
    expect(parsePlayerTimestamp("1:70:00")).toBeNull();
    expect(parsePlayerTimestamp("abc")).toBeNull();
    expect(parsePlayerTimestamp(Number.NaN)).toBeNull();
  });

  it("按站点严格校验倍速上下限，阻止 YouTube 越界触发会员倍速", () => {
    expect(getSitePlaybackRateBounds("bilibili")).toEqual({ min: 0.25, max: 4 });
    expect(getSitePlaybackRateBounds("youtube")).toEqual({ min: 0.25, max: 2 });

    expect(parseControlVideoPlayerArgs(JSON.stringify({ action: "rate", rate: 3 }), { site: "bilibili" })).toEqual({
      action: "rate",
      rate: 3
    });
    expect(parseControlVideoPlayerArgs(JSON.stringify({ action: "rate", rate: 2 }), { site: "youtube" })).toEqual({
      action: "rate",
      rate: 2
    });

    expect(() =>
      parseControlVideoPlayerArgs(JSON.stringify({ action: "rate", rate: 2.5 }), { site: "youtube" })
    ).toThrow(/YouTube.*0\.25.*2/);
    expect(() =>
      parseControlVideoPlayerArgs(JSON.stringify({ action: "rate", rate: 5 }), { site: "bilibili" })
    ).toThrow(/B 站.*0\.25.*4/);
    expect(() =>
      parseControlVideoPlayerArgs(JSON.stringify({ action: "rate", rate: 0.1 }), { site: "bilibili" })
    ).toThrow(/0\.25.*4/);
  });

  it("校验 seek、volume、ab_loop 参数边界与别名归一化", () => {
    expect(
      parseControlVideoPlayerArgs(JSON.stringify({ action: "seekTo", time: "01:30" }), { duration: 180 })
    ).toEqual({ action: "seek", time: 90 });

    expect(() =>
      parseControlVideoPlayerArgs(JSON.stringify({ action: "seek", time: 200 }), { duration: 180 })
    ).toThrow(/超出视频总时长/);

    expect(
      parseControlVideoPlayerArgs(JSON.stringify({ action: "volume", volume: 65, muted: false }))
    ).toEqual({ action: "volume", volume: 65, muted: false });

    expect(() => parseControlVideoPlayerArgs(JSON.stringify({ action: "volume" }))).toThrow(/volume.*muted/);
    expect(() => parseControlVideoPlayerArgs(JSON.stringify({ action: "volume", volume: 120 }))).toThrow(/0 到 100/);

    expect(
      parseControlVideoPlayerArgs(
        JSON.stringify({ action: "ab_loop", from: "01:20", to: "01:45", label: "核心推导" }),
        { duration: 300 }
      )
    ).toEqual({ action: "ab_loop", from: 80, to: 105, label: "核心推导" });

    expect(() =>
      parseControlVideoPlayerArgs(JSON.stringify({ action: "ab_loop", from: 50, to: 50 }), { duration: 300 })
    ).toThrow(/必须大于/);
    expect(() =>
      parseControlVideoPlayerArgs(JSON.stringify({ action: "ab_loop", from: 50, to: 50.5 }), { duration: 300 })
    ).toThrow(/至少为 1 秒/);
    expect(() =>
      parseControlVideoPlayerArgs(JSON.stringify({ action: "ab_loop", from: 50, to: 320 }), { duration: 300 })
    ).toThrow(/超出视频总时长/);

    expect(parseControlVideoPlayerArgs(JSON.stringify({ action: "clear_loop" }))).toEqual({
      action: "clear_ab_loop"
    });
    expect(() => parseControlVideoPlayerArgs("not-json")).toThrow(/合法 JSON 对象/);
    expect(() => parseControlVideoPlayerArgs(JSON.stringify({ action: "fullscreen" }))).toThrow(/不支持的播放器动作/);
  });

  it("提供稳定的时间区间文案与 IPC 边界类型守卫", () => {
    expect(formatPlayerRangeLabel(80, 105)).toBe("01:20 - 01:45");
    expect(formatPlayerRangeLabel(3605, 3665)).toBe("1:00:05 - 1:01:05");
    expect(formatPlayerCommandSummary({ action: "ab_loop", from: 80, to: 105 })).toBe("AB 复读 01:20 - 01:45");

    expect(isVideoPlayerControlCommand({ action: "seek", time: 42 })).toBe(true);
    expect(isVideoPlayerControlCommand({ action: "seek", time: -1 })).toBe(false);
    expect(
      isVideoPlayerControlResult({
        ok: true,
        action: "pause",
        message: "已暂停播放",
        summary: "暂停播放",
        state: {
          currentTime: 12,
          paused: true,
          playbackRate: 1,
          volume: 80,
          muted: false,
          abLoop: null
        }
      })
    ).toBe(true);
    expect(isVideoPlayerControlResult({ ok: false, error: "播放器未就绪" })).toBe(true);
    expect(isVideoPlayerControlResult({ ok: true })).toBe(false);
  });
});

describe("createControlVideoPlayerToolDescriptor 免审批执行与思维链回显", () => {
  it("通过工具循环免审批自动执行并向思维链发送 custom_tool 状态回显", async () => {
    const executedCommands: unknown[] = [];
    const statuses: ToolStatusPayload[] = [];
    const requestApproval = vi.fn();

    const descriptor = createControlVideoPlayerToolDescriptor<ToolStatusPayload>({
      site: "bilibili",
      duration: 300,
      execute: async (command) => {
        executedCommands.push(command);
        return {
          ok: true,
          action: command.action,
          message: "已开启 AB 复读（01:20 - 01:45）",
          summary: "AB 复读 01:20 - 01:45",
          state: {
            currentTime: 80,
            duration: 300,
            paused: false,
            playbackRate: 1,
            volume: 80,
            muted: false,
            abLoop: { from: 80, to: 105 }
          }
        };
      }
    });

    expect(descriptor.name).toBe(CONTROL_VIDEO_PLAYER_TOOL_NAME);
    expect(descriptor.requiresApproval).toBe(false);
    expect(CONTROL_VIDEO_PLAYER_TOOL.function.name).toBe(CONTROL_VIDEO_PLAYER_TOOL_NAME);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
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
                      id: "call_ab_1",
                      type: "function",
                      function: {
                        name: CONTROL_VIDEO_PLAYER_TOOL_NAME,
                        arguments: JSON.stringify({ action: "ab_loop", from: "01:20", to: "01:45" })
                      }
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  role: "assistant",
                  content: "已为你开启 01:20 - 01:45 区间循环复读。"
                }
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
      );
    vi.stubGlobal("fetch", fetchMock);

    const toolTurnMessages: unknown[] = [];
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
      messages: [{ role: "user", content: "循环复读 01:20 到 01:45" }],
      maxToolCalls: 1,
      executeSearch: async () => ({ results: [], platform: "none" }),
      extraTools: [descriptor],
      requestApproval,
      onToolStatus: (payload) => statuses.push(payload),
      onToolTurn: (msgs) => toolTurnMessages.push(...msgs)
    });

    vi.unstubAllGlobals();

    expect(finalText).toBe("已为你开启 01:20 - 01:45 区间循环复读。");
    expect(requestApproval).not.toHaveBeenCalled();
    expect(executedCommands).toEqual([{ action: "ab_loop", from: 80, to: 105 }]);
    expect(statuses).toEqual([
      {
        tool: "custom_tool",
        toolName: CONTROL_VIDEO_PLAYER_TOOL_NAME,
        label: "播放器控制",
        query: "AB 复读 01:20 - 01:45",
        callId: "call_ab_1",
        status: "searching"
      },
      {
        tool: "custom_tool",
        toolName: CONTROL_VIDEO_PLAYER_TOOL_NAME,
        label: "播放器控制",
        query: "AB 复读 01:20 - 01:45",
        callId: "call_ab_1",
        status: "done",
        meta: "已开启 AB 复读（01:20 - 01:45）"
      }
    ]);
    expect(toolTurnMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: "tool",
          tool_call_id: "call_ab_1",
          content: expect.stringContaining("AB 复读中 01:20 - 01:45")
        })
      ])
    );
  });

  it("非法参数或执行失败返回可读工具回执而不抛出未捕获异常", async () => {
    const execute = vi.fn().mockResolvedValue({
      ok: false,
      action: "play",
      error: "当前视频播放器尚未就绪"
    });
    const statuses: ControlVideoPlayerToolStatus[] = [];

    const descriptor = createControlVideoPlayerToolDescriptor<ControlVideoPlayerToolStatus>({
      site: "youtube",
      duration: 120,
      execute
    });

    const invalidOutcome = await descriptor.execute({
      call: {
        id: "call_bad_rate",
        type: "function",
        function: { name: CONTROL_VIDEO_PLAYER_TOOL_NAME, arguments: JSON.stringify({ action: "rate", rate: 3 }) }
      },
      rawArguments: JSON.stringify({ action: "rate", rate: 3 }),
      parsedArgs: { action: "rate", rate: 3 },
      hopIndex: 1,
      emitStatus: (status) => statuses.push(status),
      emitNotice: vi.fn()
    });

    expect(invalidOutcome.content).toContain("播放器控制参数无效");
    expect(invalidOutcome.content).toContain("YouTube");
    expect(execute).not.toHaveBeenCalled();

    const failedOutcome = await descriptor.execute({
      call: {
        id: "call_play_fail",
        type: "function",
        function: { name: CONTROL_VIDEO_PLAYER_TOOL_NAME, arguments: JSON.stringify({ action: "play" }) }
      },
      rawArguments: JSON.stringify({ action: "play" }),
      parsedArgs: { action: "play" },
      hopIndex: 2,
      emitStatus: (status) => statuses.push(status),
      emitNotice: vi.fn()
    });

    expect(failedOutcome.content).toContain("当前视频播放器尚未就绪");
    expect(statuses[statuses.length - 1]).toMatchObject({
      tool: "custom_tool",
      toolName: CONTROL_VIDEO_PLAYER_TOOL_NAME,
      status: "failed"
    });
  });
});
