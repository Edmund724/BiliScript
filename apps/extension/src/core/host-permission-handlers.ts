import {
  buildPermissionGrantQuery,
  checkHostPermission,
  collectPermissionMatchPatterns,
  formatOptionalPermissionRequestError,
  formatPermissionRequestError,
  isUserGesturePermissionError,
  normalizeOptionalApiPermission,
  optionalPermissionDeniedErrorMessage,
  PERMISSION_GRANT_KEEPALIVE_PORT_NAME,
  PERMISSION_GRANT_PAGE_PATH,
  permissionDeniedErrorMessage,
  revokeOriginPermission,
  toPermissionMatchPattern,
  type OptionalApiPermission
} from "./host-permissions.js";
import { consumeRuntimeLastError } from "../shared/messaging.js";
import { logWarn as defaultLogWarn } from "@biliscript/core/shared/logging";
import { isMessagePortClosedError } from "./background-content-orchestration.js";
import { withOkResponse } from "./provider-handlers.js";

export { PERMISSION_GRANT_KEEPALIVE_PORT_NAME };
import type {
  BackgroundMessage,
  BackgroundMessageHandler,
  BackgroundResponseOf,
  CheckProviderOriginResponse,
  MessageReplyDecision,
  MessageSender
} from "../shared/messaging-protocol.js";

export const PERMISSION_GRANT_POPUP_TIMEOUT_MS = 120_000;

export interface PermissionApiLike {
  onAdded?: Pick<chrome.permissions.PermissionsEvent, "addListener">;
  onRemoved?: Pick<chrome.permissions.PermissionsEvent, "addListener">;
  request?: (permissions: { origins?: string[]; permissions?: string[] }) => Promise<boolean>;
  contains?: (permissions: { origins?: string[]; permissions?: string[] }) => Promise<boolean>;
  remove?: (permissions: { origins?: string[]; permissions?: string[] }) => Promise<boolean>;
}

export interface PermissionGrantWindowsAdapter {
  create?: (options: {
    url: string;
    type: "popup";
    width: number;
    height: number;
    focused: boolean;
  }) => Promise<{ id?: number }> | { id?: number };
  remove?: (windowId: number) => Promise<void> | void;
  onRemoved?: {
    addListener: (listener: (windowId: number) => void) => void;
    removeListener: (listener: (windowId: number) => void) => void;
  };
}

export interface HostPermissionHostAdapter {
  permissions?: PermissionApiLike;
  windows?: PermissionGrantWindowsAdapter;
  staticHostPermissions?: readonly string[];
  getRuntimeUrl: (path: string) => string;
  runtimeId?: string;
  createReqId?: () => string;
  timeoutMs?: number;
  logWarn?: (message: string, detail?: unknown) => void;
}

export interface PermissionGrantKeepalivePort {
  name?: string;
  sender?: MessageSender;
  disconnect?: () => void;
  onDisconnect?: {
    addListener: (listener: () => void) => void;
    removeListener?: (listener: () => void) => void;
  };
}

export interface RequestOriginPermissionOptions {
  origins: readonly string[];
  deniedError?: string;
  timeoutPrefix?: string;
  browserTask?: AbortSignal;
}

export type RequestOriginPermissionResult =
  | { ok: true; alreadyGranted?: boolean }
  | { ok: false; error?: string };

export interface HostPermissionHandlers {
  requestProviderOrigins: BackgroundMessageHandler<"request-provider-origins">;
  requestOriginPermission: (options: RequestOriginPermissionOptions) => Promise<RequestOriginPermissionResult>;
  permissionGrantResult: BackgroundMessageHandler<"permission-grant-result">;
  checkOrigin: (target: unknown) => Promise<CheckProviderOriginResponse>;
  checkProviderOrigin: BackgroundMessageHandler<"check-provider-origin">;
  revokeProviderOrigin: BackgroundMessageHandler<"revoke-provider-origin">;
  checkOptionalPermission: BackgroundMessageHandler<"check-optional-permission">;
  requestOptionalPermission: BackgroundMessageHandler<"request-optional-permission">;
  attachKeepalivePort: (port: PermissionGrantKeepalivePort | null | undefined) => boolean;
  getActiveKeepalivePortCount: () => number;
}

type HandledPermissionMessageType =
  | "request-provider-origins"
  | "permission-grant-result"
  | "check-provider-origin"
  | "revoke-provider-origin"
  | "check-optional-permission"
  | "request-optional-permission";

type Msg<T extends HandledPermissionMessageType> = Extract<BackgroundMessage, { type: T }>;
type Reply<T extends HandledPermissionMessageType> = (response: BackgroundResponseOf<T>) => void;

interface PopupPermissionRequestSpec {
  origins: string[];
  permissions: OptionalApiPermission[];
  browserTask?: AbortSignal;
  deniedError: string;
  timeoutError: string;
  formatError: (error: unknown) => string;
}

interface PendingPermissionGrant {
  windowId: number | null;
  deniedError: string;
  settle: (result: BackgroundResponseOf<"request-provider-origins">) => void;
}

function hasPermissionRequest(
  permissions: PermissionApiLike | undefined
): permissions is PermissionApiLike & { request: NonNullable<PermissionApiLike["request"]> } {
  return typeof permissions?.request === "function";
}

function hasPermissionContains(
  permissions: PermissionApiLike | undefined
): permissions is PermissionApiLike & { contains: NonNullable<PermissionApiLike["contains"]> } {
  return typeof permissions?.contains === "function";
}

function hasPermissionRemove(
  permissions: PermissionApiLike | undefined
): permissions is PermissionApiLike & { remove: NonNullable<PermissionApiLike["remove"]> } {
  return typeof permissions?.remove === "function";
}

export function createHostPermissionHandlers(host: HostPermissionHostAdapter): HostPermissionHandlers {
  const pendingPermissionGrants = new Map<string, PendingPermissionGrant>();
  const activeKeepalivePorts = new Set<PermissionGrantKeepalivePort>();
  let permissionGrantReqSeq = 0;
  const timeoutMs = host.timeoutMs ?? PERMISSION_GRANT_POPUP_TIMEOUT_MS;
  let grantedOrigins: Set<string> | undefined;
  const { onAdded, onRemoved } = host.permissions ?? {};
  if (onAdded?.addListener && onRemoved?.addListener) {
    const invalidate = () => {
      grantedOrigins = new Set<string>();
    };
    invalidate();
    onAdded.addListener(invalidate);
    onRemoved.addListener(invalidate);
  }

  function nextReqId(): string {
    if (typeof host.createReqId === "function") {
      return host.createReqId();
    }
    return typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `perm-${Date.now()}-${++permissionGrantReqSeq}`;
  }

  function isPermissionGrantPageSender(sender: MessageSender): boolean {
    const runtimeId = host.runtimeId;
    if (runtimeId && sender?.id && sender.id !== runtimeId) {
      return false;
    }
    const expectedUrl = host.getRuntimeUrl(PERMISSION_GRANT_PAGE_PATH);
    const senderUrl = typeof sender?.url === "string" ? sender.url : "";
    return (
      senderUrl === expectedUrl ||
      senderUrl.startsWith(`${expectedUrl}?`) ||
      senderUrl.startsWith(`${expectedUrl}#`)
    );
  }

  function requestPermissionViaPopup(
    spec: PopupPermissionRequestSpec,
    windowsApi: PermissionGrantWindowsAdapter
  ): Promise<BackgroundResponseOf<"request-provider-origins">> {
    if (typeof windowsApi.create !== "function") {
      return Promise.reject(new Error("当前环境不支持弹窗授权"));
    }
    const reqId = nextReqId();
    const query = buildPermissionGrantQuery(reqId, spec.origins, spec.permissions);
    const url = host.getRuntimeUrl(`${PERMISSION_GRANT_PAGE_PATH}?${query}${spec.browserTask ? "&browser=1" : ""}`);
    const deniedError = spec.deniedError;

    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let onWindowRemoved: ((closedWindowId: number) => void) | undefined;

      const entry: PendingPermissionGrant = {
        windowId: null,
        deniedError,
        settle: (result) => {
          if (settled) {
            return;
          }
          settled = true;
          pendingPermissionGrants.delete(reqId);
          spec.browserTask?.removeEventListener("abort", abort);
          if (timer !== undefined) {
            clearTimeout(timer);
          }
          if (onWindowRemoved && typeof windowsApi.onRemoved?.removeListener === "function") {
            windowsApi.onRemoved.removeListener(onWindowRemoved);
          }
          resolve(result);
        }
      };

      pendingPermissionGrants.set(reqId, entry);

      const dismiss = (error: string) => {
        const winId = entry.windowId;
        entry.settle({ ok: false, error });
        if (winId !== null && typeof windowsApi.remove === "function") {
          void Promise.resolve(windowsApi.remove(winId)).catch(() => {});
        }
      };
      const abort = () => dismiss(deniedError);
      if (spec.browserTask?.aborted) return abort();
      spec.browserTask?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => dismiss(spec.timeoutError), timeoutMs);

      if (typeof windowsApi.onRemoved?.addListener === "function") {
        onWindowRemoved = (closedWindowId: number) => {
          if (entry.windowId !== null && closedWindowId === entry.windowId) {
            entry.settle({ ok: false, error: deniedError });
          }
        };
        windowsApi.onRemoved.addListener(onWindowRemoved);
      }

      try {
        if (typeof windowsApi.create !== "function") {
          entry.settle({ ok: false, error: spec.formatError("当前环境不支持弹窗授权") });
          return;
        }
        void Promise.resolve(
          windowsApi.create({
            url,
            type: "popup",
            width: 460,
            height: 360,
            focused: true
          })
        ).then(
          (createdWindow) => {
            if (settled) {
              if (spec.browserTask?.aborted && typeof createdWindow?.id === "number") {
                void Promise.resolve(windowsApi.remove?.(createdWindow.id)).catch(() => {});
              }
              return;
            }
            const winId = createdWindow?.id;
            if (typeof winId === "number") {
              entry.windowId = winId;
            }
          },
          (createError) => {
            entry.settle({
              ok: false,
              error: spec.formatError(createError)
            });
          }
        );
      } catch (createError) {
        entry.settle({
          ok: false,
          error: spec.formatError(createError)
        });
      }
    });
  }

  async function filterMissingItems<T extends string>(
    field: "origins" | "permissions",
    items: T[]
  ): Promise<T[]> {
    const permissions = host.permissions;
    if (!hasPermissionContains(permissions)) {
      return items;
    }
    const checks = await Promise.all(
      items.map(async (item): Promise<boolean> => {
        try {
          return !(await permissions.contains({ [field]: [item] }));
        } catch {
          return true;
        }
      })
    );
    return items.filter((_, index) => checks[index]);
  }

  function requestWithGestureFallback<T extends string>(
    field: "origins" | "permissions",
    items: T[],
    deniedMessage: (missing: T[]) => string,
    timeoutPrefix: string,
    formatError: (error: unknown) => string,
    sendResponse: (response: { ok: true } | { ok: false; error?: string }) => void
  ): MessageReplyDecision {
    const permissions = host.permissions;
    if (!hasPermissionRequest(permissions)) {
      sendResponse({ ok: false, error: "当前环境不支持申请权限" });
      return "answered";
    }
    withOkResponse(
      (async () => {
        try {
          const granted = await permissions.request({ [field]: items });
          return granted ? { ok: true } : { ok: false, error: deniedMessage(items) };
        } catch (error) {
          if (!isUserGesturePermissionError(error)) {
            throw error;
          }
          const missing = await filterMissingItems(field, items);
          if (missing.length === 0) {
            return { ok: true };
          }
          const windowsApi = host.windows;
          if (typeof windowsApi?.create !== "function") {
            throw error;
          }
          return await requestPermissionViaPopup(
            {
              origins: field === "origins" ? missing : [],
              permissions: field === "permissions" ? (missing as unknown as OptionalApiPermission[]) : [],
              deniedError: deniedMessage(missing),
              timeoutError: `${timeoutPrefix}：授权超时（${missing.join("、")}）`,
              formatError
            },
            windowsApi
          );
        }
      })(),
      sendResponse,
      formatError
    );
    return "hold";
  }

  async function requestOriginPermission(
    options: RequestOriginPermissionOptions
  ): Promise<RequestOriginPermissionResult> {
    const origins = collectPermissionMatchPatterns(options.origins);
    if (origins.length === 0) {
      return { ok: true, alreadyGranted: true };
    }
    const missing = await filterMissingItems("origins", origins);
    if (missing.length === 0) {
      return { ok: true, alreadyGranted: true };
    }
    const deniedError = options.deniedError ?? permissionDeniedErrorMessage(missing);
    const timeoutPrefix = options.timeoutPrefix ?? "申请域名权限失败";
    const permissions = host.permissions;
    if (!hasPermissionRequest(permissions)) {
      return { ok: false, error: "当前环境不支持申请权限" };
    }
    const windowsApi = host.windows;
    if (!options.browserTask) {
      try {
        const granted = await permissions.request({ origins: missing });
        return granted ? { ok: true, alreadyGranted: false } : { ok: false, error: deniedError };
      } catch (error) {
        if (!isUserGesturePermissionError(error) || !windowsApi?.create) {
          return { ok: false, error: formatPermissionRequestError(error) };
        }
      }
    }
    if (!windowsApi?.create) return { ok: false, error: "当前环境不支持弹窗授权" };
    const popupResult = await requestPermissionViaPopup(
      {
        origins: missing,
        permissions: [],
        ...(options.browserTask ? { browserTask: options.browserTask } : {}),
        deniedError,
        timeoutError: `${timeoutPrefix}：授权超时（${missing.join("、")}）`,
        formatError: formatPermissionRequestError
      },
      windowsApi
    );
    return popupResult.ok ? { ok: true, alreadyGranted: false } : popupResult;
  }

  function handleRequestProviderOrigins(
    message: Msg<"request-provider-origins">,
    _sender: MessageSender,
    sendResponse: Reply<"request-provider-origins">
  ): MessageReplyDecision {
    const origins = collectPermissionMatchPatterns(message.baseUrls);
    if (origins.length === 0) {
      sendResponse({ ok: true });
      return "answered";
    }
    return requestWithGestureFallback(
      "origins",
      origins,
      permissionDeniedErrorMessage,
      "申请域名权限失败",
      formatPermissionRequestError,
      sendResponse
    );
  }

  function handlePermissionGrantResult(
    message: Msg<"permission-grant-result">,
    sender: MessageSender,
    sendResponse: Reply<"permission-grant-result">
  ): void {
    if (!isPermissionGrantPageSender(sender)) {
      sendResponse({ ok: false, error: "拒绝非授权扩展页面的权限回包" });
      return;
    }
    const reqId = typeof message.reqId === "string" ? message.reqId.trim() : "";
    const entry = reqId ? pendingPermissionGrants.get(reqId) : undefined;
    if (!entry) {
      sendResponse({ ok: false, error: "授权请求不存在或已结束" });
      return;
    }
    entry.settle(
      message.ok
        ? { ok: true }
        : { ok: false, error: message.error || entry.deniedError }
    );
    sendResponse({ ok: true });
  }

  async function checkOrigin(target: unknown): Promise<CheckProviderOriginResponse> {
    const permissions = host.permissions;
    if (!hasPermissionContains(permissions)) {
      return { granted: false, status: "ipc-error" };
    }
    const cache = grantedOrigins;
    const result = await checkHostPermission(target, async (query) => {
      const origin = query.origins?.[0];
      if (!cache || !origin) return permissions.contains(query);
      if (cache.has(origin)) return true;
      const granted = await permissions.contains(query);
      if (granted) cache.add(origin);
      return granted;
    });
    return cache === grantedOrigins ? result : checkOrigin(target);
  }

  function handleCheckProviderOrigin(
    message: Msg<"check-provider-origin">,
    _sender: MessageSender,
    sendResponse: Reply<"check-provider-origin">
  ): void {
    void checkOrigin(message.origin).then(sendResponse);
  }

  function handleRevokeProviderOrigin(
    message: Msg<"revoke-provider-origin">,
    _sender: MessageSender,
    sendResponse: Reply<"revoke-provider-origin">
  ): void {
    const permissions = host.permissions;
    const contains = hasPermissionContains(permissions)
      ? (query: { origins?: string[]; permissions?: string[] }) => permissions.contains(query)
      : undefined;
    const remove = hasPermissionRemove(permissions)
      ? (query: { origins?: string[]; permissions?: string[] }) => permissions.remove(query)
      : undefined;
    void revokeOriginPermission(message.origin, {
      ...(contains !== undefined ? { contains } : {}),
      ...(remove !== undefined ? { remove } : {}),
      ...(host.staticHostPermissions !== undefined
        ? { staticHostPermissions: host.staticHostPermissions }
        : {})
    }).then((result) => {
      if (result.revoked && grantedOrigins) grantedOrigins = new Set();
      sendResponse(result);
    }, () => {
      const pattern = toPermissionMatchPattern(message.origin);
      sendResponse({ origins: pattern ? [pattern] : [], revoked: false });
    });
  }

  function handleCheckOptionalPermission(
    message: Msg<"check-optional-permission">,
    _sender: MessageSender,
    sendResponse: Reply<"check-optional-permission">
  ): void {
    void (async () => {
      const permission = normalizeOptionalApiPermission(message.permission);
      if (!permission) {
        sendResponse({ ok: false, granted: false, error: "不支持的可选权限" });
        return;
      }
      const permissions = host.permissions;
      if (typeof permissions?.contains !== "function") {
        sendResponse({ ok: true, granted: false });
        return;
      }
      try {
        const granted = await permissions.contains({ permissions: [permission] });
        sendResponse({ ok: true, granted: Boolean(granted) });
      } catch (error) {
        sendResponse({ ok: false, granted: false, error: formatOptionalPermissionRequestError(error) });
      }
    })();
  }

  function handleRequestOptionalPermission(
    message: Msg<"request-optional-permission">,
    _sender: MessageSender,
    sendResponse: Reply<"request-optional-permission">
  ): MessageReplyDecision {
    const permission = normalizeOptionalApiPermission(message.permission);
    if (!permission) {
      sendResponse({ ok: false, error: "不支持的可选权限" });
      return "answered";
    }
    return requestWithGestureFallback(
      "permissions",
      [permission],
      optionalPermissionDeniedErrorMessage,
      "申请可选权限失败",
      formatOptionalPermissionRequestError,
      sendResponse
    );
  }

  function disconnectRejectedPort(port: PermissionGrantKeepalivePort): void {
    try {
      port.disconnect?.();
    } catch (error) {
      if (!isMessagePortClosedError(error)) {
        (host.logWarn ?? defaultLogWarn)("[BILISCRIPT] rejected keepalive port disconnect failed", error);
      }
    }
  }

  function attachKeepalivePort(port: PermissionGrantKeepalivePort | null | undefined): boolean {
    if (!port || port.name !== PERMISSION_GRANT_KEEPALIVE_PORT_NAME) {
      return false;
    }
    if (port.sender && !isPermissionGrantPageSender(port.sender)) {
      disconnectRejectedPort(port);
      return true;
    }
    if (activeKeepalivePorts.has(port)) {
      return true;
    }
    activeKeepalivePorts.add(port);
    const onDisconnect = () => {
      consumeRuntimeLastError();
      activeKeepalivePorts.delete(port);
      port.onDisconnect?.removeListener?.(onDisconnect);
    };
    port.onDisconnect?.addListener?.(onDisconnect);
    return true;
  }

  return {
    requestProviderOrigins: handleRequestProviderOrigins,
    requestOriginPermission,
    permissionGrantResult: handlePermissionGrantResult,
    checkOrigin,
    checkProviderOrigin: handleCheckProviderOrigin,
    revokeProviderOrigin: handleRevokeProviderOrigin,
    checkOptionalPermission: handleCheckOptionalPermission,
    requestOptionalPermission: handleRequestOptionalPermission,
    attachKeepalivePort,
    getActiveKeepalivePortCount: () => activeKeepalivePorts.size
  };
}
