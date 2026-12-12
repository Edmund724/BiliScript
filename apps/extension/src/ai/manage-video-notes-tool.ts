import type { ChatToolDefinition } from "@biliscript/core/ai/protocol-adapter";
import type { ToolApprovalPromptSpec, ToolDescriptor } from "@biliscript/core/ai/tool-registry";
import type { NoteExportTarget } from "@biliscript/core/settings/defaults";
import { formatClock } from "@biliscript/core/shared/clock-text";

export const MANAGE_VIDEO_NOTES_TOOL_NAME = "manage_video_notes" as const;
export const MANAGE_VIDEO_NOTES_EXPORT_DOWNLOAD_APPROVAL_KEY = "manage_video_notes:export_download" as const;

export type ManageVideoNotesAction =
  | "add_highlight"
  | "read_draft"
  | "append_draft"
  | "replace_section"
  | "replace_draft"
  | "export_note";

export type ManageVideoNotesExportTarget = "default" | NoteExportTarget;

export interface ManageVideoNotesExecutionRequest {
  action: ManageVideoNotesAction;
  text?: string;
  timestamp?: number | null;
  source?: "subtitle" | "overview";
  heading?: string;
  content?: string;
  target?: ManageVideoNotesExportTarget;
}

export interface ManageVideoNotesExecutionResult {
  ok: boolean;
  content: string;
  meta?: string;
  resultCount?: number;
  error?: string;
}

export type ExecuteManageVideoNotesFn = (
  request: ManageVideoNotesExecutionRequest,
  signal?: AbortSignal | null
) => Promise<ManageVideoNotesExecutionResult>;

export interface ManageVideoNotesToolStatusPayload {
  tool: "custom_tool";
  toolName: typeof MANAGE_VIDEO_NOTES_TOOL_NAME;
  label?: string;
  query: string;
  callId?: string;
  status: "searching" | "done" | "failed" | "cancelled";
  resultCount?: number;
  meta?: string;
}

export interface CreateManageVideoNotesToolOptions {
  execute: ExecuteManageVideoNotesFn;
  defaultExportTarget?: NoteExportTarget;
  downloadSubdir?: string;
}

const ACTION_LABELS: Record<ManageVideoNotesAction, string> = {
  add_highlight: "写入高亮批注",
  read_draft: "读取笔记草稿",
  append_draft: "追加笔记草稿",
  replace_section: "更新草稿小节",
  replace_draft: "重写笔记草稿",
  export_note: "导出视频笔记"
};

export const MANAGE_VIDEO_NOTES_TOOL: ChatToolDefinition = {
  type: "function",
  function: {
    name: MANAGE_VIDEO_NOTES_TOOL_NAME,
    description:
      "Manage current video highlights & note draft: add_highlight(deduped), read_draft, append_draft, replace_section, replace_draft, export_note(only on explicit user request; local download asks approval).",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: Object.keys(ACTION_LABELS) },
        text: { type: "string" },
        timestamp: { type: "number", minimum: 0, description: "Video timestamp in seconds (mm:ss accepted)" },
        source: { type: "string", enum: ["subtitle", "overview"] },
        heading: { type: "string" },
        content: { type: "string" },
        target: { type: "string", enum: ["default", "download", "obsidian"] }
      },
      required: ["action"]
    }
  }
};

export function parseFlexibleTimestampSeconds(value: unknown): number | null {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  const raw = String(value).trim().replace(/^[\[\(（\s]+|[\]\)）\s]+$/g, "");
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?s?$/i.test(raw)) {
    const n = Number(raw.replace(/s$/i, ""));
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(raw);
  if (!m) return null;
  const a = +m[1]!, b = +m[2]!, c = m[3] !== undefined ? +m[3] : null;
  return b < 60 && (c === null || c < 60) ? (c !== null ? a * 3600 + b * 60 + c : a * 60 + b) : null;
}

export function normalizeManageVideoNotesExportTarget(value: unknown): ManageVideoNotesExportTarget {
  const raw = String(value ?? "").trim().toLowerCase();
  return raw === "download" || raw === "obsidian" ? raw : "default";
}

export function resolveEffectiveExportTarget(
  requested: ManageVideoNotesExportTarget | undefined,
  defaultExportTarget: NoteExportTarget = "download"
): NoteExportTarget {
  return requested === "obsidian" || requested === "download"
    ? requested
    : defaultExportTarget === "obsidian"
      ? "obsidian"
      : "download";
}

export function parseManageVideoNotesArgs(rawArguments: string): ManageVideoNotesExecutionRequest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(String(rawArguments ?? "").trim());
  } catch {
    throw new Error("参数须为 JSON 对象");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("参数须为 JSON 对象");
  const obj = parsed as Record<string, unknown>;
  const rawAction = String(obj.action ?? "").trim();
  if (!Object.prototype.hasOwnProperty.call(ACTION_LABELS, rawAction)) throw new Error(`无效 action: ${rawAction}`);
  const action = rawAction as ManageVideoNotesAction;
  const str = (k: string) => (typeof obj[k] === "string" ? (obj[k] as string).trim() : "");

  if (action === "add_highlight") {
    const text = str("text");
    if (!text) throw new Error("缺少 text");
    return { action, text, timestamp: parseFlexibleTimestampSeconds(obj.timestamp), source: obj.source === "overview" ? "overview" : "subtitle" };
  }
  if (action === "read_draft") return { action };
  if (action === "append_draft") {
    const content = str("content");
    if (!content) throw new Error("缺少 content");
    const heading = str("heading");
    return { action, content, ...(heading ? { heading } : {}) };
  }
  if (action === "replace_section") {
    const heading = str("heading"), content = str("content");
    if (!heading || !content) throw new Error("缺少 heading 或 content");
    return { action, heading, content };
  }
  if (action === "replace_draft") {
    if (obj.content !== undefined && typeof obj.content !== "string") throw new Error("content 须为字符串");
    return { action, content: typeof obj.content === "string" ? obj.content : "" };
  }
  const content = str("content");
  return { action, target: normalizeManageVideoNotesExportTarget(obj.target), ...(content ? { content } : {}) };
}

export function resolveManageVideoNotesApproval(
  parsedArgs: Record<string, unknown> | null,
  options: { defaultExportTarget?: NoteExportTarget; downloadSubdir?: string } = {}
): ToolApprovalPromptSpec | null {
  if (!parsedArgs || String(parsedArgs.action ?? "").trim() !== "export_note") return null;
  if (resolveEffectiveExportTarget(normalizeManageVideoNotesExportTarget(parsedArgs.target), options.defaultExportTarget) !== "download") {
    return null;
  }
  const configuredTarget: NoteExportTarget =
    options.defaultExportTarget === "obsidian" ? "obsidian" : "download";
  const subdir = configuredTarget === "download" ? String(options.downloadSubdir || "").trim() : "";
  return {
    toolName: MANAGE_VIDEO_NOTES_TOOL_NAME,
    approvalKey: MANAGE_VIDEO_NOTES_EXPORT_DOWNLOAD_APPROVAL_KEY,
    title: "导出笔记到本地",
    summary: "将当前视频笔记写入本地 .md（可能覆盖同名文件）",
    detail: subdir ? `目录：${subdir}` : "浏览器默认下载目录",
    riskLevel: "medium"
  };
}

function formatQuery(req: ManageVideoNotesExecutionRequest): string {
  if (req.action === "add_highlight") {
    const t = req.text || "";
    return `${req.timestamp != null ? `${formatClock(req.timestamp, { hours: "auto" })} ` : ""}${t.slice(0, 28)}${t.length > 28 ? "…" : ""}`.trim();
  }
  if (req.action === "export_note") return req.target === "obsidian" ? "Obsidian" : "Markdown";
  return req.heading ? `「${req.heading}」` : ACTION_LABELS[req.action];
}

export function createManageVideoNotesToolDescriptor<
  TStatus extends ManageVideoNotesToolStatusPayload = ManageVideoNotesToolStatusPayload
>(options: CreateManageVideoNotesToolOptions): ToolDescriptor<TStatus> {
  return {
    name: MANAGE_VIDEO_NOTES_TOOL_NAME,
    definition: MANAGE_VIDEO_NOTES_TOOL,
    unavailableActionLabel: "管理视频笔记",
    resolveApproval: ({ parsedArgs }) => resolveManageVideoNotesApproval(parsedArgs, options),
    async execute(ctx) {
      let req: ManageVideoNotesExecutionRequest;
      try {
        req = parseManageVideoNotesArgs(ctx.rawArguments);
      } catch (e) {
        return { content: `参数错误：${e instanceof Error ? e.message : String(e)}` };
      }
      const base = {
        tool: "custom_tool" as const,
        toolName: MANAGE_VIDEO_NOTES_TOOL_NAME,
        label: ACTION_LABELS[req.action],
        query: formatQuery(req),
        callId: ctx.call.id
      };
      ctx.emitStatus({ ...base, status: "searching" } as TStatus);
      try {
        const res = await options.execute(req, ctx.signal);
        if (!res.ok) {
          ctx.emitStatus({ ...base, status: "failed" } as TStatus);
          return { content: res.content || `操作失败：${res.error || ""}` };
        }
        ctx.emitStatus({
          ...base,
          status: "done",
          ...(res.resultCount !== undefined ? { resultCount: res.resultCount } : {}),
          ...(res.meta ? { meta: res.meta } : {})
        } as TStatus);
        return { content: res.content };
      } catch (e) {
        ctx.emitStatus({ ...base, status: ctx.signal?.aborted ? "cancelled" : "failed" } as TStatus);
        if (ctx.signal?.aborted) throw e;
        return { content: `执行失败：${e instanceof Error ? e.message : String(e)}` };
      }
    }
  };
}
