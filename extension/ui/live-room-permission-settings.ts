import {
  checkHostPermissionViaBackground,
  requestProviderOriginsViaBackground
} from "../core/host-permissions.js";
import { LIVE_ROOM_ORIGIN_PATTERN } from "../live/live-room-script-registration.js";
import { sendRuntimeMessage } from "../shared/messaging.js";

export interface LiveRoomPermissionSettingsElements {
  liveRoomPermissionStatus: HTMLElement;
  liveRoomPermissionBtn: HTMLButtonElement;
}

export interface LiveRoomPermissionSettingsController {
  refresh(): Promise<void>;
  dispose(): void;
}

export function bindLiveRoomPermissionSettings(
  elements: LiveRoomPermissionSettingsElements,
  setStatus: (text: string, isError?: boolean) => void
): LiveRoomPermissionSettingsController {
  let disposed = false;
  let granted = false;
  let busy = false;
  let refreshGeneration = 0;

  function render(): void {
    if (disposed) return;
    elements.liveRoomPermissionStatus.textContent = granted ? "已授权" : "未授权";
    elements.liveRoomPermissionBtn.disabled = busy;
    elements.liveRoomPermissionBtn.dataset.granted = granted ? "true" : "false";
    elements.liveRoomPermissionBtn.textContent = busy
      ? "处理中…"
      : granted
        ? "取消授权"
        : "授权直播间";
  }

  async function refresh(): Promise<void> {
    if (disposed) return;
    const generation = ++refreshGeneration;
    try {
      const result = await checkHostPermissionViaBackground(LIVE_ROOM_ORIGIN_PATTERN);
      if (disposed || generation !== refreshGeneration) return;
      granted = result.granted;
    } catch {
      if (disposed || generation !== refreshGeneration) return;
      granted = false;
    }
    render();
  }

  async function togglePermission(): Promise<void> {
    if (disposed || busy) return;
    busy = true;
    render();
    try {
      if (!granted) {
        const result = await requestProviderOriginsViaBackground([LIVE_ROOM_ORIGIN_PATTERN]);
        if (disposed) return;
        if (result.ok) {
          granted = true;
          setStatus("已授权 B 站直播间伴看权限");
        } else {
          setStatus(result.error || "未授权 B 站直播间权限", true);
        }
      } else {
        const result = await sendRuntimeMessage({
          type: "revoke-provider-origin",
          origin: LIVE_ROOM_ORIGIN_PATTERN
        });
        if (disposed) return;
        if (result?.revoked) {
          granted = false;
          setStatus("已取消 B 站直播间权限");
        } else {
          await refresh();
          if (!disposed && granted) {
            setStatus("取消直播间权限失败，可在浏览器扩展权限设置中手动移除", true);
          }
        }
      }
    } catch (error) {
      if (!disposed) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : typeof error === "object" && error !== null && "message" in error && typeof error.message === "string" && error.message
              ? error.message
              : "更新直播间权限失败";
        setStatus(message, true);
      }
    } finally {
      if (!disposed) {
        busy = false;
        render();
      }
    }
  }

  elements.liveRoomPermissionBtn.addEventListener("click", () => void togglePermission());
  render();

  return {
    refresh,
    dispose() {
      disposed = true;
      refreshGeneration += 1;
      busy = false;
    }
  };
}
