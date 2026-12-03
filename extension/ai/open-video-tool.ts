import {
  parseOpenVideoTimeSeconds,
  type OpenVideoInput,
  type OpenVideoResult
} from "../agent-bridge/open-video.js";
import { formatClock } from "../shared/clock-text.js";
import { isAbortedMarkerError, isAbortNamedError } from "../shared/error-helpers.js";
import type { ChatToolDefinition } from "./protocol-adapter.js";
import type { ToolDescriptor, ToolExecutionContext, ToolExecutionOutcome } from "./tool-registry.js";
import type { ToolStatusPayload } from "./tool-loop.js";

export const OPEN_VIDEO_TOOL_NAME = "open_video";
export const MAX_OPEN_VIDEO_CALLS_PER_TURN = 3;

export const OPEN_VIDEO_TOOL: ChatToolDefinition = {
  type: "function",
  function: {
    name: OPEN_VIDEO_TOOL_NAME,
    description:
      "在浏览器中受控打开或定位 B 站 / YouTube 视频播放页（免审批自动执行，单轮上限 3 次）。仅允许双站视频白名单，拒绝非视频页与第三方外链。若目标视频已在标签页打开，自动复用该标签页并在同分 P 时页内无刷新跳播到指定时间点；不会原地覆盖其他视频标签页。",
    parameters: {
      type: "object",
      properties: {
        video: {
          type: "string",
          description: "目标视频标识：B 站 BV 号、av 号、YouTube 11 位视频 ID 或双站视频链接"
        },
        page: {
          type: "number",
          minimum: 1,
          description: "可选 B 站分 P 序号（正整数，默认 1）"
        },
        time: {
          oneOf: [
            { type: "number", minimum: 0 },
            { type: "string" }
          ],
          description: "可选跳转时间点（非负秒数或 mm:ss / hh:mm:ss 字符串）"
        },
        active: {
          type: "boolean",
          description: "是否激活目标标签页并置顶浏览器窗口（默认 true；false 仅后台静默打开）"
        }
      },
      required: ["video"]
    }
  }
};

function parseOpenVideoToolArgs(parsedArgs: Record<string, unknown> | null): OpenVideoInput {
  if (!parsedArgs || typeof parsedArgs.video !== "string" || !parsedArgs.video.trim()) {
    throw new Error("video 必须是非空字符串");
  }
  const input: OpenVideoInput = {
    video: parsedArgs.video.trim()
  };
  if (parsedArgs.page !== undefined) {
    const page = Number(parsedArgs.page);
    if (!Number.isInteger(page) || page < 1) {
      throw new Error("page 必须是大于等于 1 的整数");
    }
    input.page = page;
  }
  if (parsedArgs.time !== undefined) {
    if (typeof parsedArgs.time !== "number" && typeof parsedArgs.time !== "string") {
      throw new Error("time 必须是非负秒数或 mm:ss / hh:mm:ss 字符串");
    }
    parseOpenVideoTimeSeconds(parsedArgs.time);
    input.time = parsedArgs.time;
  }
  if (parsedArgs.active !== undefined) {
    if (typeof parsedArgs.active !== "boolean") {
      throw new Error("active 必须是布尔值");
    }
    input.active = parsedArgs.active;
  }
  return input;
}

function buildStatusQuerySummary(input: OpenVideoInput): string {
  const parts: string[] = [input.video];
  if (input.page !== undefined && input.page > 1) {
    parts.push(`P${input.page}`);
  }
  if (input.time !== undefined) {
    const seconds = parseOpenVideoTimeSeconds(input.time);
    if (seconds !== undefined) {
      parts.push(formatClock(seconds, { hours: "auto" }));
    }
  }
  return parts.join(" · ");
}

export function formatOpenVideoResultForTool(result: OpenVideoResult): string {
  const siteLabel = result.site === "youtube" ? "YouTube" : "B 站";
  const action = result.reusedExistingTab ? "已复用现有标签页" : "已新建标签页";
  const focusLabel = result.active ? "已激活并置顶窗口" : "后台静默打开";
  const seekLabel = result.seekAppliedInPage ? "，已在页内无刷新跳转至目标时间点" : "";
  return `${action}打开 ${siteLabel} 视频 ${result.videoId}（tabId: ${result.tabId}，${focusLabel}${seekLabel}）。\n链接：${result.url}`;
}

export interface CreateOpenVideoToolOptions {
  execute: (input: OpenVideoInput) => Promise<OpenVideoResult>;
}

export function createOpenVideoToolDescriptor(
  options: CreateOpenVideoToolOptions
): ToolDescriptor<ToolStatusPayload> {
  let callsUsed = 0;

  return {
    name: OPEN_VIDEO_TOOL_NAME,
    definition: OPEN_VIDEO_TOOL,
    unavailableActionLabel: "打开视频",
    requiresApproval: false,
    async execute(ctx: ToolExecutionContext<ToolStatusPayload>): Promise<ToolExecutionOutcome> {
      if (callsUsed >= MAX_OPEN_VIDEO_CALLS_PER_TURN) {
        return {
          content: `本轮打开视频次数已达上限（${MAX_OPEN_VIDEO_CALLS_PER_TURN} 次），请基于已打开的视频标签页继续操作或提示用户手动打开。`
        };
      }

      let input: OpenVideoInput;
      try {
        input = parseOpenVideoToolArgs(ctx.parsedArgs);
      } catch (error) {
        return {
          content: `open_video 参数无效：${error instanceof Error ? error.message : String(error)}`
        };
      }

      const querySummary = buildStatusQuerySummary(input);
      callsUsed += 1;
      ctx.emitStatus({
        tool: "custom_tool",
        toolName: OPEN_VIDEO_TOOL_NAME,
        label: "打开视频",
        status: "searching",
        query: querySummary,
        callId: ctx.call.id
      });

      try {
        const result = await options.execute(input);
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: OPEN_VIDEO_TOOL_NAME,
          label: "打开视频",
          status: "done",
          query: querySummary,
          callId: ctx.call.id
        });
        return {
          content: formatOpenVideoResultForTool(result)
        };
      } catch (error) {
        if (isAbortedMarkerError(error) || isAbortNamedError(error) || ctx.signal?.aborted) {
          throw error;
        }
        const message = error instanceof Error && error.message ? error.message : String(error);
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: OPEN_VIDEO_TOOL_NAME,
          label: "打开视频",
          status: "failed",
          query: querySummary,
          callId: ctx.call.id
        });
        return {
          content: `打开视频失败：${message}`
        };
      }
    }
  };
}
