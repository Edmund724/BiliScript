import type { ToolApprovalDecision, ToolApprovalRequest } from "@biliscript/core/ai/tool-registry";

export interface SessionToolApprovalStore {
  isAllowed(conversationId: string, approvalKey: string): boolean;
  allowForSession(conversationId: string, approvalKey: string): void;
  getAllowedKeys(conversationId: string): string[];
  syncConversation(conversationId: string): void;
  clear(): void;
}

export function createSessionToolApprovalStore(): SessionToolApprovalStore {
  let boundConversationId = "";
  const allowedKeys = new Set<string>();

  function normalizeId(value: string): string {
    return String(value || "").trim();
  }

  function normalizeKey(value: string): string {
    return String(value || "").trim();
  }

  return {
    isAllowed(conversationId: string, approvalKey: string): boolean {
      const id = normalizeId(conversationId);
      const key = normalizeKey(approvalKey);
      return Boolean(id && key && id === boundConversationId && allowedKeys.has(key));
    },
    allowForSession(conversationId: string, approvalKey: string): void {
      const id = normalizeId(conversationId);
      const key = normalizeKey(approvalKey);
      if (!id || !key) {
        return;
      }
      if (id !== boundConversationId) {
        allowedKeys.clear();
        boundConversationId = id;
      }
      allowedKeys.add(key);
    },
    getAllowedKeys(conversationId: string): string[] {
      const id = normalizeId(conversationId);
      if (!id || id !== boundConversationId) {
        return [];
      }
      return Array.from(allowedKeys);
    },
    syncConversation(conversationId: string): void {
      const id = normalizeId(conversationId);
      if (id !== boundConversationId) {
        allowedKeys.clear();
        boundConversationId = id;
      }
    },
    clear(): void {
      boundConversationId = "";
      allowedKeys.clear();
    }
  };
}

export const sessionToolApprovals: SessionToolApprovalStore = createSessionToolApprovalStore();

export function isSessionToolApproved(conversationId: string, approvalKey: string): boolean {
  return sessionToolApprovals.isAllowed(conversationId, approvalKey);
}

export function approveToolForSession(conversationId: string, approvalKey: string): void {
  sessionToolApprovals.allowForSession(conversationId, approvalKey);
}

export function getSessionApprovedTools(conversationId: string): string[] {
  return sessionToolApprovals.getAllowedKeys(conversationId);
}

export function syncSessionToolApprovalConversation(conversationId: string): void {
  sessionToolApprovals.syncConversation(conversationId);
}

export function clearSessionToolApprovals(): void {
  sessionToolApprovals.clear();
}

export interface PendingApprovalEntry {
  readonly request: ToolApprovalRequest;
  readonly promise: Promise<ToolApprovalDecision>;
  resolve(decision: ToolApprovalDecision): void;
  cancel(reason?: Error): void;
}

export interface PendingApprovalManager {
  create(request: ToolApprovalRequest, onCancel?: () => void): PendingApprovalEntry;
  resolve(requestId: string, decision: ToolApprovalDecision): boolean;
  cancel(requestId: string, reason?: Error): boolean;
  cancelAll(reason?: Error): void;
  hasPending(): boolean;
  pendingCount(): number;
}

export function createPendingApprovalManager(): PendingApprovalManager {
  interface InternalEntry {
    request: ToolApprovalRequest;
    settled: boolean;
    resolveFn: (decision: ToolApprovalDecision) => void;
    rejectFn: (error: Error) => void;
    onCancel?: () => void;
  }

  const entries = new Map<string, InternalEntry>();

  function create(request: ToolApprovalRequest, onCancel?: () => void): PendingApprovalEntry {
    const existing = entries.get(request.requestId);
    if (existing) {
      cancel(request.requestId, new Error("工具审批请求被新请求替换"));
    }
    let resolveFn!: (decision: ToolApprovalDecision) => void;
    let rejectFn!: (error: Error) => void;
    const promise = new Promise<ToolApprovalDecision>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const internal: InternalEntry = {
      request,
      settled: false,
      resolveFn,
      rejectFn,
      ...(onCancel ? { onCancel } : {})
    };
    entries.set(request.requestId, internal);

    return {
      request,
      promise,
      resolve(decision: ToolApprovalDecision) {
        resolveEntry(request.requestId, decision);
      },
      cancel(reason?: Error) {
        cancel(request.requestId, reason);
      }
    };
  }

  function resolveEntry(requestId: string, decision: ToolApprovalDecision): boolean {
    const entry = entries.get(requestId);
    if (!entry || entry.settled) {
      return false;
    }
    entry.settled = true;
    entries.delete(requestId);
    entry.resolveFn(decision);
    return true;
  }

  function cancel(requestId: string, reason?: Error): boolean {
    const entry = entries.get(requestId);
    if (!entry || entry.settled) {
      return false;
    }
    entry.settled = true;
    entries.delete(requestId);
    entry.onCancel?.();
    entry.rejectFn(reason ?? new Error("工具审批已中止"));
    return true;
  }

  function cancelAll(reason?: Error): void {
    const ids = Array.from(entries.keys());
    for (const id of ids) {
      cancel(id, reason);
    }
  }

  return {
    create,
    resolve: resolveEntry,
    cancel,
    cancelAll,
    hasPending() {
      return entries.size > 0;
    },
    pendingCount() {
      return entries.size;
    }
  };
}
