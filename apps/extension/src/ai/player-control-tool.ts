import type { ChatToolDefinition } from "@biliscript/core/ai/protocol-adapter";
import type { ToolDescriptor, ToolExecutionContext } from "@biliscript/core/ai/tool-registry";
import type { SiteId } from "@biliscript/reader/shared/site";
import { isAbortedMarkerError, isAbortNamedError } from "@biliscript/core/shared/error-helpers";
import {
  CONTROL_VIDEO_PLAYER_TOOL_NAME,
  formatPlayerClock,
  formatPlayerCommandSummary,
  formatPlayerRangeLabel,
  formatPlayerRate,
  parseControlVideoPlayerArgs,
  type VideoPlayerControlCommand,
  type VideoPlayerControlResult
} from "@biliscript/core/shared/video-player-control";

export { CONTROL_VIDEO_PLAYER_TOOL_NAME };

export type ExecuteVideoPlayerControlFn = (
  command: VideoPlayerControlCommand,
  signal?: AbortSignal | null
) => Promise<VideoPlayerControlResult>;

export interface ControlVideoPlayerToolStatus {
  tool: "custom_tool";
  toolName: typeof CONTROL_VIDEO_PLAYER_TOOL_NAME;
  label: string;
  query: string;
  callId?: string;
  status: "searching" | "done" | "failed" | "cancelled";
  meta?: string;
}

export const CONTROL_VIDEO_PLAYER_TOOL: ChatToolDefinition = {
  type: "function",
  function: {
    name: CONTROL_VIDEO_PLAYER_TOOL_NAME,
    description:
      "操控当前视频播放器（免审批自动执行）。支持 action：seek(time)、play、pause、rate(B 站 0.25–4，YouTube 0.25–2)、volume(0–100 或 muted)、ab_loop([from, to] 区间循环，跨度≥1s)、clear_ab_loop。时间支持秒数或 mm:ss / hh:mm:ss。",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["seek", "play", "pause", "rate", "volume", "ab_loop", "clear_ab_loop"],
          description: "播放器动作"
        },
        time: { type: "number", minimum: 0, description: "seek 目标时间（秒或 mm:ss）" },
        rate: { type: "number", minimum: 0.25, description: "倍速（B 站 0.25–4，YouTube 0.25–2）" },
        volume: { type: "number", minimum: 0, maximum: 100, description: "音量 0–100" },
        muted: { type: "boolean", description: "是否静音" },
        from: { type: "number", minimum: 0, description: "ab_loop 起点（秒或 mm:ss）" },
        to: { type: "number", minimum: 0, description: "ab_loop 终点（秒或 mm:ss）" },
        label: { type: "string", description: "ab_loop 可选标签" }
      },
      required: ["action"]
    }
  }
};

export function formatVideoPlayerControlToolResponse(
  result: Extract<VideoPlayerControlResult, { ok: true }>
): string {
  const { state } = result;
  const parts = [
    `进度 ${formatPlayerClock(state.currentTime)}`,
    state.paused ? "已暂停" : "播放中",
    formatPlayerRate(state.playbackRate),
    state.muted ? `静音（${state.volume}%）` : `音量 ${state.volume}%`
  ];
  if (state.abLoop) {
    parts.push(`AB 复读中 ${formatPlayerRangeLabel(state.abLoop.from, state.abLoop.to)}`);
  }
  return `${result.message}（${parts.join(" · ")}）`;
}

export interface CreateControlVideoPlayerToolOptions {
  execute: ExecuteVideoPlayerControlFn;
  site?: SiteId;
  duration?: number;
}

export function createControlVideoPlayerToolDescriptor<TStatus = ControlVideoPlayerToolStatus>(
  options: CreateControlVideoPlayerToolOptions
): ToolDescriptor<TStatus> {
  return {
    name: CONTROL_VIDEO_PLAYER_TOOL_NAME,
    definition: CONTROL_VIDEO_PLAYER_TOOL,
    unavailableActionLabel: "操控播放器",
    requiresApproval: false,
    async execute(ctx: ToolExecutionContext<TStatus>) {
      let command: VideoPlayerControlCommand;
      try {
        command = parseControlVideoPlayerArgs(ctx.rawArguments, {
          ...(options.site !== undefined ? { site: options.site } : {}),
          ...(options.duration !== undefined ? { duration: options.duration } : {})
        });
      } catch (error) {
        return { content: `播放器控制参数无效：${error instanceof Error ? error.message : String(error)}` };
      }

      const summary = formatPlayerCommandSummary(command);
      const emit = (status: ControlVideoPlayerToolStatus["status"], query = summary, meta?: string) => {
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: CONTROL_VIDEO_PLAYER_TOOL_NAME,
          label: "播放器控制",
          query,
          callId: ctx.call.id,
          status,
          ...(meta ? { meta } : {})
        } as TStatus);
      };

      emit("searching");
      try {
        const result = await options.execute(command, ctx.signal);
        if (!result.ok) {
          emit("failed");
          return { content: `播放器控制未完成：${result.error}` };
        }
        emit("done", result.summary || summary, result.message);
        return { content: formatVideoPlayerControlToolResponse(result) };
      } catch (error) {
        if (isAbortedMarkerError(error) || isAbortNamedError(error) || ctx.signal?.aborted) {
          throw error;
        }
        emit("failed");
        return { content: `播放器控制失败：${error instanceof Error && error.message ? error.message : String(error)}` };
      }
    }
  };
}
