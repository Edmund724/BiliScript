import {
  queryBiliCollections,
  type CollectionOrder,
  type CollectionsQueryInput,
  type CollectionsQueryResult,
  type CollectionsSource
} from "../bilibili/collections-api.js";
import type { JsonTransport } from "../bilibili/gateway-core.js";
import { formatClock } from "../shared/clock-text.js";
import { isAbortedMarkerError, isAbortNamedError } from "../shared/error-helpers.js";
import type { ChatToolDefinition } from "./protocol-adapter.js";
import type { ToolDescriptor, ToolExecutionContext, ToolExecutionOutcome } from "./tool-registry.js";
import type { ToolStatusPayload } from "./tool-loop.js";

export const READ_BILI_COLLECTIONS_TOOL_NAME = "read_bili_collections";
export const MAX_READ_BILI_COLLECTIONS_CALLS_PER_TURN = 4;

const VALID_SOURCES = new Set<CollectionsSource>(["watchlater", "folders", "folder", "all"]);
const VALID_ORDERS = new Set<CollectionOrder>(["mtime", "pubtime", "view"]);

export const READ_BILI_COLLECTIONS_TOOL: ChatToolDefinition = {
  type: "function",
  function: {
    name: READ_BILI_COLLECTIONS_TOOL_NAME,
    description:
      "只读检索当前浏览器登录账号的 B 站「稍后再看」及个人收藏夹/订阅合集（免审批自动执行）。支持传入 source（watchlater / folders / folder / all）、folder（收藏夹编号、标题或完整链接）、keyword、order（mtime / pubtime / view）、page、pageSize（默认 20，上限 50）与 includeInvalid。筛出候选视频后可接续 fetch_video_context 或 read_transcript_range 后台无头精读。",
    parameters: {
      type: "object",
      properties: {
        source: {
          type: "string",
          enum: ["watchlater", "folders", "folder", "all"],
          description: "片单来源：watchlater（稍后再看）、folders（目录列举）、folder（指定收藏夹/合集）、all（跨源搜索）"
        },
        folder: {
          type: "string",
          description: "可选收藏夹/合集编号、标题文本，或完整的 B 站稍后再看/收藏夹页面链接"
        },
        keyword: {
          type: "string",
          description: "可选筛选关键词（按标题、UP 主与简介匹配）"
        },
        order: {
          type: "string",
          enum: ["mtime", "pubtime", "view"],
          description: "可选排序方式：mtime（最近收藏）、pubtime（最新投稿）、view（最多播放）"
        },
        page: {
          type: "number",
          minimum: 1,
          description: "页码（默认 1）"
        },
        pageSize: {
          type: "number",
          minimum: 1,
          maximum: 50,
          description: "每页返回条数（默认 20，最大 50）"
        },
        includeInvalid: {
          type: "boolean",
          description: "是否保留已失效视频条目（默认 false）"
        }
      }
    }
  }
};

function formatDateYmd(unixSeconds?: number): string {
  if (!unixSeconds || !Number.isFinite(unixSeconds) || unixSeconds <= 0) return "";
  const date = new Date(unixSeconds * 1000);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseCollectionsToolArgs(parsedArgs: Record<string, unknown> | null): CollectionsQueryInput {
  if (!parsedArgs) return {};
  const input: CollectionsQueryInput = {};
  if (parsedArgs.source !== undefined) {
    const source = String(parsedArgs.source).trim() as CollectionsSource;
    if (!VALID_SOURCES.has(source)) {
      throw new Error('source 必须是 "watchlater"、"folders"、"folder" 或 "all"');
    }
    input.source = source;
  }
  if (parsedArgs.folder !== undefined) {
    if (typeof parsedArgs.folder !== "string") {
      throw new Error("folder 必须是字符串");
    }
    const folder = parsedArgs.folder.trim();
    if (folder) input.folder = folder;
  }
  if (parsedArgs.keyword !== undefined) {
    if (typeof parsedArgs.keyword !== "string") {
      throw new Error("keyword 必须是字符串");
    }
    const keyword = parsedArgs.keyword.trim();
    if (keyword) input.keyword = keyword;
  }
  if (parsedArgs.order !== undefined) {
    const order = String(parsedArgs.order).trim() as CollectionOrder;
    if (!VALID_ORDERS.has(order)) {
      throw new Error('order 必须是 "mtime"、"pubtime" 或 "view"');
    }
    input.order = order;
  }
  if (parsedArgs.page !== undefined) {
    const page = Number(parsedArgs.page);
    if (!Number.isFinite(page) || page < 1) {
      throw new Error("page 必须是大于等于 1 的整数");
    }
    input.page = Math.floor(page);
  }
  if (parsedArgs.pageSize !== undefined) {
    const pageSize = Number(parsedArgs.pageSize);
    if (!Number.isFinite(pageSize) || pageSize < 1) {
      throw new Error("pageSize 必须是正整数");
    }
    input.pageSize = Math.floor(pageSize);
  }
  if (parsedArgs.includeInvalid !== undefined) {
    if (typeof parsedArgs.includeInvalid !== "boolean") {
      throw new Error("includeInvalid 必须是布尔值");
    }
    input.includeInvalid = parsedArgs.includeInvalid;
  }
  return input;
}

function buildStatusQuerySummary(input: CollectionsQueryInput): string {
  const parts: string[] = [];
  if (input.source === "folders") parts.push("收藏目录");
  else if (input.source === "all" || (!input.source && !input.folder && input.keyword)) parts.push("跨源片单");
  else if (input.folder) parts.push(input.folder);
  else parts.push("稍后再看");
  if (input.keyword) parts.push(`「${input.keyword}」`);
  return parts.join(" ");
}

function formatFolderKindLabel(kind: "created_folder" | "collected_folder" | "collected_season"): string {
  if (kind === "created_folder") return "自建收藏夹";
  if (kind === "collected_folder") return "订阅收藏夹";
  return "订阅合集";
}

function formatOrderLabel(order?: CollectionOrder): string {
  if (order === "pubtime") return "最新投稿";
  if (order === "view") return "最多播放";
  if (order === "mtime") return "最近收藏";
  return "";
}

export function formatCollectionsResultForTool(result: CollectionsQueryResult): string {
  const lines: string[] = [];
  const headerParts: string[] = [];
  if (result.account) {
    headerParts.push(`B 站账号：${result.account.uname}（mid: ${result.account.mid}）`);
  }
  if (result.folderInfo) {
    const kindLabel = formatFolderKindLabel(result.folderInfo.kind);
    const ownerPart = result.folderInfo.ownerName ? ` · UP: ${result.folderInfo.ownerName}` : "";
    headerParts.push(
      `目标片单：${result.folderInfo.title}（${kindLabel} · ID: ${result.folderInfo.id} · 共 ${result.folderInfo.mediaCount} 项${ownerPart}）`
    );
  } else if (result.source === "watchlater") {
    headerParts.push("来源：稍后再看");
  } else if (result.source === "folders") {
    headerParts.push("来源：收藏夹与订阅合集目录");
  } else if (result.source === "all") {
    headerParts.push("来源：跨源检索（稍后再看 + 全部自建收藏夹）");
  }
  if (headerParts.length > 0) {
    lines.push(headerParts.join(" | "));
  }

  if (result.scopeNotice) {
    lines.push(result.scopeNotice);
  }

  if (result.candidates && result.candidates.length > 0) {
    lines.push(`匹配到多个候选目录（共 ${result.candidates.length} 个），请指定具体编号或完整标题：`);
    for (const folder of result.candidates) {
      const kindLabel = formatFolderKindLabel(folder.kind);
      const visibility = folder.isPrivate ? "私密" : "公开";
      const ownerPart = folder.ownerName ? ` · UP: ${folder.ownerName}` : "";
      lines.push(`- [${folder.id}] ${folder.title}（${kindLabel} · ${visibility} · ${folder.mediaCount} 项${ownerPart}）`);
    }
    return lines.join("\n");
  }

  if (result.folders) {
    lines.push(`共 ${result.folders.length} 个目录：`);
    for (const folder of result.folders) {
      const kindLabel = formatFolderKindLabel(folder.kind);
      const visibility = folder.isPrivate ? "私密" : "公开";
      const ownerPart = folder.ownerName ? ` · UP: ${folder.ownerName}` : "";
      lines.push(`- [${folder.id}] ${folder.title}（${kindLabel} · ${visibility} · ${folder.mediaCount} 项${ownerPart}）`);
    }
    return lines.join("\n");
  }

  const metaSummary: string[] = [
    `第 ${result.page} 页（本页 ${result.items.length} 条 / 共 ${result.totalCount} 条，每页上限 ${result.pageSize}）`
  ];
  const orderLabel = formatOrderLabel(result.order);
  if (orderLabel) {
    metaSummary.push(`排序：${orderLabel}`);
  }
  if (result.filteredInvalidCount > 0) {
    metaSummary.push(`已自动隐藏 ${result.filteredInvalidCount} 条失效视频`);
  }
  if (result.hasMore && result.nextPage) {
    metaSummary.push(`还有更多（下一页 page=${result.nextPage}）`);
  }
  lines.push(metaSummary.join(" · "));

  if (result.items.length === 0) {
    lines.push("未找到符合条件的视频条目。");
  } else {
    result.items.forEach((item, index) => {
      const num = (result.page - 1) * result.pageSize + index + 1;
      const invalidTag = item.invalid ? "[已失效] " : "";
      const durationText = item.durationSec > 0 ? formatClock(item.durationSec, { hours: "auto" }) : "未知时长";
      const meta: string[] = [
        item.bvid || "无BV号",
        `UP: ${item.author}`,
        durationText,
        `来源: ${item.sourceLabel}`
      ];
      if (item.pageCount && item.pageCount > 1) {
        meta.push(`${item.pageCount}P`);
      }
      if (item.progressSec && item.progressSec > 0) {
        meta.push(`已看至 ${formatClock(item.progressSec, { hours: "auto" })}`);
      }
      const addDate = formatDateYmd(item.favOrAddTimestamp);
      if (addDate) {
        meta.push(`存入 ${addDate}`);
      } else {
        const pubDate = formatDateYmd(item.pubTimestamp);
        if (pubDate) meta.push(`发布 ${pubDate}`);
      }
      lines.push(`${num}. ${invalidTag}${item.title}（${meta.join(" | ")}）`);
      if (item.introSnippet) {
        lines.push(`   简介：${item.introSnippet}`);
      }
    });
  }

  lines.push(
    "提示：如需深入核验候选视频内容与关键时间点，可调用 fetch_video_context(target) 或 read_transcript_range(from, to, video)。"
  );
  return lines.join("\n");
}

export interface CreateReadBiliCollectionsToolOptions {
  transport: JsonTransport;
  execute?: (input: CollectionsQueryInput) => Promise<CollectionsQueryResult>;
}

export function createReadBiliCollectionsToolDescriptor(
  options: CreateReadBiliCollectionsToolOptions
): ToolDescriptor<ToolStatusPayload> {
  let callsUsed = 0;

  return {
    name: READ_BILI_COLLECTIONS_TOOL_NAME,
    definition: READ_BILI_COLLECTIONS_TOOL,
    unavailableActionLabel: "检索 B 站片单",
    requiresApproval: false,
    async execute(ctx: ToolExecutionContext<ToolStatusPayload>): Promise<ToolExecutionOutcome> {
      if (callsUsed >= MAX_READ_BILI_COLLECTIONS_CALLS_PER_TURN) {
        return {
          content: `本轮 B 站片单查询次数已达上限（${MAX_READ_BILI_COLLECTIONS_CALLS_PER_TURN} 次），请基于已获取的片单结果继续分析或作答。`
        };
      }

      let input: CollectionsQueryInput;
      try {
        input = parseCollectionsToolArgs(ctx.parsedArgs);
      } catch (error) {
        return {
          content: `read_bili_collections 参数无效：${error instanceof Error ? error.message : String(error)}`
        };
      }

      const querySummary = buildStatusQuerySummary(input);
      callsUsed += 1;
      ctx.emitStatus({
        tool: "custom_tool",
        toolName: READ_BILI_COLLECTIONS_TOOL_NAME,
        label: "检索 B 站片单",
        status: "searching",
        query: querySummary,
        callId: ctx.call.id
      });

      try {
        const result = options.execute
          ? await options.execute(input)
          : await queryBiliCollections(options.transport, input);
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: READ_BILI_COLLECTIONS_TOOL_NAME,
          label: "检索 B 站片单",
          status: "done",
          query: querySummary,
          callId: ctx.call.id,
          resultCount: result.folders
            ? result.folders.length
            : result.candidates
              ? result.candidates.length
              : result.items.length
        });
        return {
          content: formatCollectionsResultForTool(result)
        };
      } catch (error) {
        if (isAbortedMarkerError(error) || isAbortNamedError(error) || ctx.signal?.aborted) {
          throw error;
        }
        const message = error instanceof Error && error.message ? error.message : String(error);
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: READ_BILI_COLLECTIONS_TOOL_NAME,
          label: "检索 B 站片单",
          status: "failed",
          query: querySummary,
          callId: ctx.call.id
        });
        return {
          content: `读取 B 站片单失败：${message}`
        };
      }
    }
  };
}
