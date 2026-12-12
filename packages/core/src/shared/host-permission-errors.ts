export const HOST_PERMISSION_HINT = "该平台域名未授权，请在保存时允许权限";
export const HOST_INVALID_ORIGIN_HINT = "请求地址不合法，请检查平台 baseUrl 配置";
export const HOST_IPC_ERROR_HINT = "扩展后台连接中断（可能刚完成更新），请刷新当前页面后重试";

export type HostPermissionStatus = "granted" | "denied" | "invalid-origin" | "ipc-error";
export type HostPermissionFailureStatus = Exclude<HostPermissionStatus, "granted">;
export type HostPermissionResult =
  | { granted: true; status: "granted" }
  | { granted: false; status: HostPermissionFailureStatus };

export function hostPermissionErrorMessage(status: HostPermissionFailureStatus): string {
  switch (status) {
    case "invalid-origin":
      return HOST_INVALID_ORIGIN_HINT;
    case "ipc-error":
      return HOST_IPC_ERROR_HINT;
    case "denied":
      return HOST_PERMISSION_HINT;
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

export interface HostPermissionGateError extends Error {
  readonly hostPermissionStatus: HostPermissionFailureStatus;
}

export function makeHostPermissionGateError(status: HostPermissionFailureStatus): HostPermissionGateError {
  return Object.assign(new Error(hostPermissionErrorMessage(status)), {
    hostPermissionStatus: status
  });
}

export function getHostPermissionGateStatus(error: unknown): HostPermissionFailureStatus | null {
  if (error && typeof error === "object" && "hostPermissionStatus" in error) {
    const status = Reflect.get(error, "hostPermissionStatus");
    if (status === "denied" || status === "invalid-origin" || status === "ipc-error") {
      return status;
    }
  }
  const message =
    error instanceof Error
      ? error.message
      : error && typeof error === "object" && "message" in error && typeof error.message === "string"
        ? error.message
        : typeof error === "string"
          ? error
          : "";
  const trimmed = message.trim();
  if (trimmed === HOST_PERMISSION_HINT) return "denied";
  if (trimmed === HOST_INVALID_ORIGIN_HINT) return "invalid-origin";
  if (trimmed === HOST_IPC_ERROR_HINT) return "ipc-error";
  return null;
}

export function isHostPermissionGateError(error: unknown): boolean {
  return getHostPermissionGateStatus(error) !== null;
}
