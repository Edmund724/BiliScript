import {
  checkHostPermissionViaBackground,
  getHostPermissionGateStatus,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT,
  hostPermissionErrorMessage,
  permissionDeniedErrorMessage,
  requestProviderOriginsViaBackground,
  toPermissionMatchPattern,
  type HostPermissionResult,
  type ProviderOriginsProxyResult
} from "../core/host-permissions.js";
import { getRuntimeCapabilities } from "../shared/runtime-capabilities.js";
import { getActiveReaderDocument, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { safeRemoveListener } from "@biliscript/reader/shared/cross-doc";

export type HostPermissionRecoveryTrigger = "grant" | "recheck";
export type HostPermissionTerminalStatus = "ipc-error" | "invalid-origin";

export interface HostPermissionVisibilityDocument extends EventTarget {
  readonly visibilityState: string;
  readonly hidden?: boolean;
}

export interface HostPermissionRecoveryState<Token> {
  readonly armed: boolean;
  readonly origin: string;
  readonly granting: boolean;
  readonly token: Token | null;
}

export interface HostPermissionRecoveryDeps<Token> {
  isCurrent(token: Token): boolean;
  canGrant?(token: Token): boolean;
  resolveCurrentOrigin(token: Token): Promise<string | null | undefined> | string | null | undefined;
  onGrantStart?(token: Token, origin: string): void;
  onGranted(token: Token, detail: { trigger: HostPermissionRecoveryTrigger }): void;
  onGrantDenied(token: Token, detail: { origin: string; errorText: string }): void;
  onOriginChanged(token: Token, detail: { origin: string; errorText: string }): void;
  onTerminalError(
    token: Token,
    detail: {
      status: HostPermissionTerminalStatus;
      errorText: string;
      trigger: HostPermissionRecoveryTrigger;
    }
  ): void;
  onOriginUnresolved(token: Token, error?: unknown): void;
  requestHostPermissions?: (origins: string[]) => Promise<ProviderOriginsProxyResult>;
  checkHostPermission?: (origin: string) => Promise<HostPermissionResult>;
  getActiveDocument?: () => HostPermissionVisibilityDocument | null;
  onActiveDocumentChange?: (listener: () => void) => () => void;
  onSettingsClosed?: (listener: () => void) => () => void;
}

export interface HostPermissionRecovery<Token> {
  arm(origin: string, token: Token): void;
  invalidate(): void;
  grant(): void;
  recheck(): Promise<void>;
  getState(): HostPermissionRecoveryState<Token>;
  dispose(): void;
}

interface ArmedSlot<Token> {
  origin: string;
  granting: boolean;
  token: Token;
}

function defaultGetActiveDocument(): HostPermissionVisibilityDocument | null {
  return typeof document !== "undefined" ? getActiveReaderDocument() : null;
}

function defaultOnActiveDocumentChange(listener: () => void): () => void {
  return onActiveHostChange(() => {
    listener();
  });
}

export function createHostPermissionRecovery<Token>(
  deps: HostPermissionRecoveryDeps<Token>
): HostPermissionRecovery<Token> {
  let slot: ArmedSlot<Token> | null = null;
  let epoch = 0;
  let disposed = false;

  let visibilityDoc: HostPermissionVisibilityDocument | null = null;
  let activeHostUnsubscribe: (() => void) | null = null;
  let settingsClosedUnsubscribe: (() => void) | null = null;

  function handleVisibilityChange(): void {
    if (disposed || !visibilityDoc) {
      return;
    }
    if (visibilityDoc.visibilityState !== "visible" || visibilityDoc.hidden === true) {
      return;
    }
    void recheck();
  }

  function detachListeners(): void {
    if (visibilityDoc) {
      safeRemoveListener(visibilityDoc, "visibilitychange", handleVisibilityChange);
      visibilityDoc = null;
    }
    if (activeHostUnsubscribe) {
      activeHostUnsubscribe();
      activeHostUnsubscribe = null;
    }
    if (settingsClosedUnsubscribe) {
      settingsClosedUnsubscribe();
      settingsClosedUnsubscribe = null;
    }
  }

  function syncListeners(): void {
    const activeSlot = slot;
    const shouldListen =
      !disposed &&
      activeSlot !== null &&
      Boolean(activeSlot.origin) &&
      !activeSlot.granting &&
      deps.isCurrent(activeSlot.token);
    if (!shouldListen) {
      detachListeners();
      return;
    }
    const nextDoc = deps.getActiveDocument ? deps.getActiveDocument() : defaultGetActiveDocument();
    if (!nextDoc) {
      if (visibilityDoc) {
        safeRemoveListener(visibilityDoc, "visibilitychange", handleVisibilityChange);
        visibilityDoc = null;
      }
    } else if (visibilityDoc !== nextDoc) {
      if (visibilityDoc) {
        safeRemoveListener(visibilityDoc, "visibilitychange", handleVisibilityChange);
      }
      visibilityDoc = nextDoc;
      visibilityDoc.addEventListener("visibilitychange", handleVisibilityChange);
    }
    if (!activeHostUnsubscribe) {
      const subscribeHost = deps.onActiveDocumentChange ?? defaultOnActiveDocumentChange;
      activeHostUnsubscribe = subscribeHost(() => {
        syncListeners();
      });
    }
    if (!settingsClosedUnsubscribe && deps.onSettingsClosed) {
      settingsClosedUnsubscribe = deps.onSettingsClosed(() => {
        void recheck();
      });
    }
  }

  function invalidate(): void {
    epoch += 1;
    slot = null;
    detachListeners();
  }

  function arm(nextOrigin: string, nextToken: Token): void {
    const normalized = toPermissionMatchPattern(nextOrigin);
    if (disposed || !normalized || !getRuntimeCapabilities().supportsHostPermissionRecovery) {
      invalidate();
      return;
    }
    epoch += 1;
    slot = {
      origin: normalized,
      granting: false,
      token: nextToken
    };
    syncListeners();
  }

  function grant(): void {
    const activeSlot = slot;
    if (disposed || !activeSlot || !activeSlot.origin || activeSlot.granting) {
      return;
    }
    const snapshotToken = activeSlot.token;
    if (!deps.isCurrent(snapshotToken)) {
      return;
    }
    if (deps.canGrant && !deps.canGrant(snapshotToken)) {
      return;
    }
    const targetOrigin = activeSlot.origin;
    const snapshotEpoch = epoch;
    const requestPermissions = deps.requestHostPermissions ?? requestProviderOriginsViaBackground;
    const requestPromise = requestPermissions([targetOrigin]);

    activeSlot.granting = true;
    syncListeners();
    deps.onGrantStart?.(snapshotToken, targetOrigin);

    const isStillCurrent = (): boolean =>
      !disposed &&
      slot === activeSlot &&
      epoch === snapshotEpoch &&
      deps.isCurrent(snapshotToken);

    void requestPromise.then(
      (result) => {
        if (!isStillCurrent()) {
          return;
        }
        if (result?.ok) {
          invalidate();
          deps.onGranted(snapshotToken, { trigger: "grant" });
          return;
        }
        if (getHostPermissionGateStatus(result?.error) === "ipc-error") {
          invalidate();
          deps.onTerminalError(snapshotToken, {
            status: "ipc-error",
            errorText: HOST_IPC_ERROR_HINT,
            trigger: "grant"
          });
          return;
        }
        activeSlot.granting = false;
        activeSlot.origin = targetOrigin;
        syncListeners();
        deps.onGrantDenied(snapshotToken, {
          origin: targetOrigin,
          errorText: result?.error || permissionDeniedErrorMessage([targetOrigin])
        });
      },
      () => {
        if (!isStillCurrent()) {
          return;
        }
        invalidate();
        deps.onTerminalError(snapshotToken, {
          status: "ipc-error",
          errorText: HOST_IPC_ERROR_HINT,
          trigger: "grant"
        });
      }
    );
  }

  async function recheck(): Promise<void> {
    const activeSlot = slot;
    if (disposed || !activeSlot || !activeSlot.origin || activeSlot.granting) {
      return;
    }
    const snapshotToken = activeSlot.token;
    if (!deps.isCurrent(snapshotToken)) {
      return;
    }
    const snapshotEpoch = epoch;
    const prevOrigin = activeSlot.origin;

    const isStillCurrent = (): boolean =>
      !disposed &&
      slot === activeSlot &&
      epoch === snapshotEpoch &&
      activeSlot.origin === prevOrigin &&
      !activeSlot.granting &&
      deps.isCurrent(snapshotToken);

    let resolvedOrigin: string | null = null;
    let originResolved = false;
    let resolveError: unknown = undefined;
    try {
      const rawOrigin = await deps.resolveCurrentOrigin(snapshotToken);
      if (rawOrigin !== undefined) {
        resolvedOrigin = rawOrigin ? toPermissionMatchPattern(rawOrigin) : null;
        originResolved = true;
      }
    } catch (error) {
      originResolved = false;
      resolveError = error;
    }

    if (!isStillCurrent()) {
      return;
    }

    if (!originResolved) {
      invalidate();
      deps.onOriginUnresolved(snapshotToken, resolveError);
      return;
    }

    const checkPermission = deps.checkHostPermission ?? checkHostPermissionViaBackground;
    const permission = await checkPermission(resolvedOrigin ?? "");

    if (!isStillCurrent()) {
      return;
    }

    if (permission.granted) {
      invalidate();
      deps.onGranted(snapshotToken, { trigger: "recheck" });
      return;
    }

    if (permission.status === "ipc-error" || permission.status === "invalid-origin") {
      invalidate();
      deps.onTerminalError(snapshotToken, {
        status: permission.status,
        errorText: hostPermissionErrorMessage(permission.status),
        trigger: "recheck"
      });
      return;
    }

    if (resolvedOrigin && resolvedOrigin !== prevOrigin) {
      activeSlot.origin = resolvedOrigin;
      activeSlot.granting = false;
      syncListeners();
      deps.onOriginChanged(snapshotToken, {
        origin: resolvedOrigin,
        errorText: HOST_PERMISSION_HINT
      });
    }
  }

  function getState(): HostPermissionRecoveryState<Token> {
    if (!slot) {
      return {
        armed: false,
        origin: "",
        granting: false,
        token: null
      };
    }
    return {
      armed: true,
      origin: slot.origin,
      granting: slot.granting,
      token: slot.token
    };
  }

  function dispose(): void {
    disposed = true;
    invalidate();
  }

  return {
    arm,
    invalidate,
    grant,
    recheck,
    getState,
    dispose
  };
}
