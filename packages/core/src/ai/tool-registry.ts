import type { ChatToolDefinition } from "./protocol-adapter.js";
import type { ChatMessage, ChatToolCall } from "./types.js";

export const MAX_TOOL_LOOP_HOPS = 8;

export type ToolApprovalDecision = "allow" | "allow-session" | "deny";

export type ToolApprovalRiskLevel = "medium" | "high";

export interface ToolApprovalPromptSpec {
  toolName: string;
  approvalKey?: string;
  title: string;
  summary: string;
  detail?: string;
  argsPreview?: string;
  riskLevel?: ToolApprovalRiskLevel;
}

export interface ToolApprovalRequest {
  requestId: string;
  callId: string;
  toolName: string;
  approvalKey: string;
  title: string;
  summary: string;
  detail?: string;
  argsPreview?: string;
  riskLevel?: ToolApprovalRiskLevel;
}

export type RequestToolApprovalFn = (
  request: ToolApprovalRequest,
  signal?: AbortSignal | null
) => Promise<ToolApprovalDecision>;

export interface ToolExecutionOutcome {
  content: string;
  extraMessages?: ChatMessage[];
  persistedContent?: string;
}

export interface ToolApprovalCheckInput {
  call: ChatToolCall;
  rawArguments: string;
  parsedArgs: Record<string, unknown> | null;
}

export interface ToolExecutionContext<TStatus = unknown> {
  call: ChatToolCall;
  rawArguments: string;
  parsedArgs: Record<string, unknown> | null;
  signal?: AbortSignal | null;
  hopIndex: number;
  emitStatus: (payload: TStatus) => void;
  emitNotice: (text: string) => void;
}

export interface ToolDescriptor<TStatus = unknown> {
  readonly name: string;
  readonly definition: ChatToolDefinition;
  readonly unavailableActionLabel?: string;
  readonly requiresApproval?: boolean;
  readonly parallelRead?: true;
  readonly defaultApprovalTitle?: string;
  readonly defaultApprovalSummary?: string;
  readonly approvalRiskLevel?: ToolApprovalRiskLevel;
  resolveApproval?: (input: ToolApprovalCheckInput) => ToolApprovalPromptSpec | null | undefined;
  execute: (ctx: ToolExecutionContext<TStatus>) => Promise<ToolExecutionOutcome> | ToolExecutionOutcome;
}

export interface ToolRegistry<TStatus = unknown> {
  register(descriptor: ToolDescriptor<TStatus>): void;
  registerMany(descriptors: readonly ToolDescriptor<TStatus>[]): void;
  get(name: string): ToolDescriptor<TStatus> | undefined;
  has(name: string): boolean;
  list(): readonly ToolDescriptor<TStatus>[];
  definitions(): ChatToolDefinition[];
  names(): string[];
  unavailableActionLabels(): string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseToolArgumentsObject(rawArguments: string): Record<string, unknown> | null {
  const trimmed = String(rawArguments ?? "").trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function formatToolArgsPreview(rawArguments: string, maxChars = 240): string {
  const trimmed = String(rawArguments ?? "").trim();
  if (!trimmed || trimmed === "{}") {
    return "";
  }
  let formatted = trimmed;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isPlainRecord(parsed) && Object.keys(parsed).length === 0) {
      return "";
    }
    formatted = JSON.stringify(parsed, null, 2);
  } catch {
  }
  if (formatted.length <= maxChars) {
    return formatted;
  }
  return `${formatted.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function resolveDescriptorApprovalPrompt<TStatus>(
  descriptor: ToolDescriptor<TStatus>,
  input: ToolApprovalCheckInput
): ToolApprovalPromptSpec | null {
  if (descriptor.resolveApproval) {
    const custom = descriptor.resolveApproval(input);
    if (!custom) {
      return null;
    }
    const argsPreview = custom.argsPreview ?? formatToolArgsPreview(input.rawArguments);
    return {
      ...custom,
      toolName: custom.toolName || descriptor.name,
      approvalKey: (custom.approvalKey || custom.toolName || descriptor.name).trim(),
      ...(argsPreview ? { argsPreview } : {})
    };
  }
  if (!descriptor.requiresApproval) {
    return null;
  }
  const argsPreview = formatToolArgsPreview(input.rawArguments);
  return {
    toolName: descriptor.name,
    approvalKey: descriptor.name,
    title: descriptor.defaultApprovalTitle || `执行工具 ${descriptor.name}`,
    summary: descriptor.defaultApprovalSummary || descriptor.definition.function.description || `允许调用 ${descriptor.name}`,
    ...(descriptor.approvalRiskLevel ? { riskLevel: descriptor.approvalRiskLevel } : {}),
    ...(argsPreview ? { argsPreview } : {})
  };
}

export function formatToolDeniedContent(
  request: Pick<ToolApprovalRequest, "toolName" | "title" | "summary">
): string {
  const label = request.title?.trim() || request.toolName;
  return `用户已拒绝执行工具「${request.toolName}」（${label}）。请尊重用户决定，不要再次尝试该操作，直接基于已有信息向用户说明并继续作答。`;
}

export function formatHopLimitInterceptContent(maxHops: number): string {
  return `本轮工具调用已达最大跳数上限（${maxHops} 跳），请停止调用工具并立即基于已有信息给出最终回答。`;
}

export function createToolRegistry<TStatus = unknown>(
  initial: readonly ToolDescriptor<TStatus>[] = []
): ToolRegistry<TStatus> {
  const byName = new Map<string, ToolDescriptor<TStatus>>();

  function register(descriptor: ToolDescriptor<TStatus>): void {
    const name = String(descriptor.name || "").trim();
    if (!name) {
      throw new Error("ToolDescriptor.name 不能为空");
    }
    if (descriptor.definition.function.name !== name) {
      throw new Error(`ToolDescriptor.name (${name}) 与 definition.function.name (${descriptor.definition.function.name}) 不一致`);
    }
    byName.set(name, descriptor);
  }

  function registerMany(descriptors: readonly ToolDescriptor<TStatus>[]): void {
    for (const descriptor of descriptors) {
      register(descriptor);
    }
  }

  registerMany(initial);

  return {
    register,
    registerMany,
    get(name: string) {
      return byName.get(name);
    },
    has(name: string) {
      return byName.has(name);
    },
    list() {
      return Array.from(byName.values());
    },
    definitions() {
      return Array.from(byName.values(), (item) => item.definition);
    },
    names() {
      return Array.from(byName.keys());
    },
    unavailableActionLabels() {
      const labels: string[] = [];
      for (const item of byName.values()) {
        const label = item.unavailableActionLabel?.trim();
        if (label && !labels.includes(label)) {
          labels.push(label);
        }
      }
      return labels;
    }
  };
}
