import { bindOverlayScrollbars } from "@biliscript/reader/ui/overlay-scrollbar";
import type { Settings } from "@biliscript/core/settings/defaults";
import {
  ALL_URLS_MATCH_PATTERN,
  formatOptionalPermissionRequestError,
  formatPermissionRequestError,
  optionalPermissionDeniedErrorMessage,
  parsePermissionGrantParams,
  MICROPHONE_GRANT_PORT_NAME,
  PERMISSION_GRANT_KEEPALIVE_PORT_NAME,
  PERMISSION_GRANT_PAGE_PATH,
  permissionDeniedErrorMessage,
  SCREENSHOT_CAPTURE_PERMISSION_DENIED_MESSAGE,
  type OptionalApiPermission,
  type PermissionGrantParams
} from "../core/host-permissions.js";
import { isHtmlButton } from "@biliscript/reader/shared/cross-doc";
import {
  normalizeReaderPalette,
  normalizeReaderTheme,
  resolveEffectiveTheme,
  resolveReaderThemeMode,
  writeThemeSnapshot
} from "../shared/host-theme.js";
import { consumeRuntimeLastError, sendRuntimeMessage } from "../shared/messaging.js";

export { parsePermissionGrantParams, PERMISSION_GRANT_KEEPALIVE_PORT_NAME, type PermissionGrantParams };

export const PERMISSION_GRANT_WAITING_BUTTON_TEXT = "等待浏览器确认…";
export const PERMISSION_GRANT_WAITING_STATUS_TEXT = "请在浏览器弹出的权限提示中点击允许…";
export const PERMISSION_GRANT_RETRY_BUTTON_TEXT = "重试授权";
export const PERMISSION_GRANT_INVALID_PARAMS_TEXT = "授权参数无效或已失效，请关闭此窗口后重试。";
const PERMISSION_GRANT_KEEPALIVE_INTERVAL_MS = 18_000;

function applyAppearance(settings: Partial<Settings>, doc: Document = document): void {
  const root = doc.documentElement;
  root.setAttribute("data-biliscript-onboarding", "1");
  const mode = resolveReaderThemeMode(settings);
  const theme = resolveEffectiveTheme(mode, doc);
  const palette = normalizeReaderPalette(settings.readerPalette);
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-palette", palette);
  const schemeMeta = doc.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (schemeMeta) {
    schemeMeta.setAttribute("content", mode === "dark" || mode === "light" ? mode : "light dark");
  }
  writeThemeSnapshot({ mode, palette, resolved: theme });
}

async function readStoredAppearance(): Promise<Partial<Settings>> {
  const syncStorage = globalThis.chrome?.storage?.sync;
  if (typeof syncStorage?.get === "function") {
    try {
      const stored = await syncStorage.get(["readerTheme", "readerThemeUserSet", "readerPalette"]);
      if (stored && typeof stored === "object") {
        return {
          ...(stored.readerTheme !== undefined ? { readerTheme: normalizeReaderTheme(stored.readerTheme) } : {}),
          ...(typeof stored.readerThemeUserSet === "boolean"
            ? { readerThemeUserSet: stored.readerThemeUserSet }
            : {}),
          ...(stored.readerPalette !== undefined
            ? { readerPalette: normalizeReaderPalette(stored.readerPalette) }
            : {})
        };
      }
    } catch {
    }
  }
  return {};
}

export function syncPermissionGrantAppearance(doc: Document = document): void {
  let latestSettings: Partial<Settings> = {};
  let loaded = false;

  const media = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;
  media?.addEventListener?.("change", () => {
    if (!loaded) {
      return;
    }
    const mode = resolveReaderThemeMode(latestSettings);
    if (mode === "bilibili" || mode === "system") {
      applyAppearance(latestSettings, doc);
    }
  });

  void readStoredAppearance().then((stored) => {
    loaded = true;
    latestSettings = stored;
    applyAppearance(latestSettings, doc);
  });
}

function openPermissionGrantKeepalivePort(): { disconnect: () => void } | null {
  const connect = globalThis.chrome?.runtime?.connect;
  if (typeof connect !== "function") {
    return null;
  }
  let port: chrome.runtime.Port;
  try {
    port = connect.call(globalThis.chrome.runtime, { name: PERMISSION_GRANT_KEEPALIVE_PORT_NAME });
  } catch {
    return null;
  }
  if (!port || typeof port.disconnect !== "function") {
    return null;
  }
  let disconnected = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  const clearHeartbeat = () => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };
  const onDisconnect = () => {
    consumeRuntimeLastError();
    disconnected = true;
    clearHeartbeat();
    port.onDisconnect?.removeListener?.(onDisconnect);
  };
  port.onDisconnect?.addListener?.(onDisconnect);
  if (typeof port.postMessage === "function") {
    heartbeatTimer = setInterval(() => {
      if (disconnected) {
        clearHeartbeat();
        return;
      }
      try {
        port.postMessage({ type: "keepalive" });
      } catch {
        clearHeartbeat();
      }
    }, PERMISSION_GRANT_KEEPALIVE_INTERVAL_MS);
  }
  return {
    disconnect() {
      if (disconnected) {
        return;
      }
      disconnected = true;
      clearHeartbeat();
      port.onDisconnect?.removeListener?.(onDisconnect);
      try {
        port.disconnect();
      } catch {
      }
    }
  };
}

const OPTIONAL_PERMISSION_LABELS: Record<OptionalApiPermission, string> = {
  downloads: "下载管理（downloads）：将视频笔记保存到系统下载目录的子文件夹"
};

function describeOptionalPermission(permission: OptionalApiPermission): string {
  return OPTIONAL_PERMISSION_LABELS[permission] || permission;
}

function bindMicrophoneGrant(allow: HTMLButtonElement, cancel: HTMLButtonElement, reason: Element): void {
  const port = chrome.runtime.connect({ name: MICROPHONE_GRANT_PORT_NAME });
  const close = () => window.close();
  port.onDisconnect.addListener(close);
  cancel.addEventListener("click", close);
  window.addEventListener("keydown", event => {
    if (event.key === "Escape") close();
  });
  const prompt = "在浏览器中点「允许」后立即开始录音。";
  reason.textContent = prompt;
  allow.hidden = true;

  function showBlocked(): void {
    reason.textContent = "麦克风已被阻止，请在设置中允许后重试。";
    allow.hidden = false;
    allow.textContent = "打开设置";
    allow.onclick = async () => {
      const url = "chrome://settings/content/siteDetails?site=" + encodeURIComponent(location.origin);
      try {
        await chrome.tabs.create({ url });
        close();
      } catch {
        reason.textContent = "无法打开设置，请在浏览器的麦克风设置中允许 BiliScript 使用麦克风。";
      }
    };
  }

  const blocked = async () => (await navigator.permissions.query({ name: "microphone" })).state === "denied";
  async function request(): Promise<void> {
    allow.hidden = true;
    reason.textContent = prompt;
    if (await blocked()) return showBlocked();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) track.stop();
      port.postMessage("granted");
    } catch (error) {
      if (await blocked()) return showBlocked();
      reason.textContent = error instanceof DOMException && error.name === "NotAllowedError"
        ? "未获得麦克风权限，请重试并选择「允许」。"
        : "无法使用麦克风，请检查设备和系统权限。";
      allow.hidden = false;
      allow.textContent = "重试";
      allow.onclick = request;
    }
  }

  port.onMessage.addListener(message => {
    if (message === "request") void request();
  });
}

export function initPermissionGrantPage(search = globalThis.location?.search ?? ""): void {
  syncPermissionGrantAppearance(document);

  const titleEl = document.getElementById("permissionGrantTitle");
  const reasonEl = document.querySelector(".grant-reason");
  const originsList = document.getElementById("permissionGrantOrigins");
  const allowNode = document.getElementById("permissionGrantAllowBtn");
  const cancelNode = document.getElementById("permissionGrantCancelBtn");
  const allowBtn = isHtmlButton(allowNode) ? allowNode : null;
  const cancelBtn = isHtmlButton(cancelNode) ? cancelNode : null;
  const statusEl = document.getElementById("permissionGrantStatus");
  if (!originsList || !allowBtn || !cancelBtn) {
    return;
  }

  if (search === "?microphone=1" && __BILISCRIPT_TARGET__ === "chromium" && titleEl && reasonEl) {
    document.title = "BiliScript｜麦克风授权";
    document.body.classList.add("grant-microphone");
    titleEl.textContent = "使用麦克风";
    originsList.remove();
    bindMicrophoneGrant(allowBtn, cancelBtn, reasonEl);
    return;
  }

  const { reqId, origins, permissions = [] } = parsePermissionGrantParams(search);
  const hasOrigins = origins.length > 0;
  const hasPermissions = permissions.length > 0;
  const isOptionalApiOnly = !hasOrigins && hasPermissions;
  const isAllUrlsCaptureOnly =
    origins.length === 1 && origins[0] === ALL_URLS_MATCH_PATTERN && !hasPermissions;

  if (isOptionalApiOnly) {
    document.title = "BiliScript｜扩展权限授权";
    if (titleEl) {
      titleEl.textContent = "允许授予以下扩展权限";
    }
    if (reasonEl) {
      reasonEl.textContent = "受浏览器安全限制，该可选权限需在扩展窗口内触发授权。点击「允许授权」后，请在浏览器弹出的提示中确认。";
    }
    allowBtn.textContent = "允许授权";
  } else if (isAllUrlsCaptureOnly) {
    document.title = "BiliScript｜截图权限授权";
    if (titleEl) {
      titleEl.textContent = "允许「截图提问」截取当前页面画面";
    }
    if (reasonEl) {
      reasonEl.textContent = "用于「截图提问」截取当前视频标签页可视区域画面，仅在主动触发截图时生效，不会扫描或修改其他网站。";
    }
    allowBtn.textContent = "允许截图";
  } else if (new URLSearchParams(search).get("browser") === "1") {
    document.title = "BiliScript｜网页查阅授权";
    if (titleEl) titleEl.textContent = "允许 AI 在以下网站查阅网页";
    if (reasonEl) {
      reasonEl.textContent = "AI 可读取网页并展开、翻页或站内搜索。页面内容可能包含登录后信息，将发给当前模型。浏览器会保留网站权限，可在扩展设置中撤销。";
    }
    allowBtn.textContent = "允许访问";
    cancelBtn.textContent = "跳过此站";
  }

  originsList.textContent = "";
  for (const origin of origins) {
    const item = document.createElement("li");
    item.textContent =
      isAllUrlsCaptureOnly && origin === ALL_URLS_MATCH_PATTERN
        ? "当前视频标签页可视区域截图权限（<all_urls>）"
        : origin;
    originsList.appendChild(item);
  }
  for (const permission of permissions) {
    const item = document.createElement("li");
    item.textContent = describeOptionalPermission(permission);
    originsList.appendChild(item);
  }

  const invalidParams = !reqId || (!hasOrigins && !hasPermissions);
  allowBtn.disabled = invalidParams;
  allowBtn.removeAttribute("aria-busy");
  cancelBtn.disabled = false;
  cancelBtn.removeAttribute("aria-busy");
  if (invalidParams && statusEl) {
    statusEl.setAttribute("role", "alert");
    statusEl.textContent = PERMISSION_GRANT_INVALID_PARAMS_TEXT;
    statusEl.hidden = false;
  }

  const keepalivePort = reqId ? openPermissionGrantKeepalivePort() : null;
  let settled = false;
  let requestInFlight = false;
  let requestSeq = 0;

  const showFailureState = (message: string): void => {
    requestInFlight = false;
    allowBtn.disabled = false;
    allowBtn.removeAttribute("aria-busy");
    allowBtn.textContent = PERMISSION_GRANT_RETRY_BUTTON_TEXT;
    cancelBtn.disabled = false;
    cancelBtn.removeAttribute("aria-busy");
    if (statusEl) {
      statusEl.setAttribute("role", "alert");
      statusEl.dataset.error = "true";
      statusEl.textContent = message;
      statusEl.hidden = false;
    }
  };

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (settled || event.key !== "Escape") {
      return;
    }
    event.preventDefault();
    cancelGrant();
  };

  const cleanupPage = (): void => {
    keepalivePort?.disconnect();
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onWindowKeyDown);
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onWindowKeyDown);
    window.addEventListener("pagehide", cleanupPage, { once: true });
    window.addEventListener("beforeunload", cleanupPage, { once: true });
  }

  const resolveDeniedError = (): string => {
    if (isAllUrlsCaptureOnly) {
      return SCREENSHOT_CAPTURE_PERMISSION_DENIED_MESSAGE;
    }
    if (hasOrigins) {
      return permissionDeniedErrorMessage(origins);
    }
    if (hasPermissions) {
      return optionalPermissionDeniedErrorMessage(permissions);
    }
    return "已取消权限申请";
  };

  const formatError = (error: unknown): string =>
    isOptionalApiOnly ? formatOptionalPermissionRequestError(error) : formatPermissionRequestError(error);

  const replyAndClose = async (ok: boolean, error?: string): Promise<void> => {
    if (reqId) {
      try {
        await sendRuntimeMessage({
          type: "permission-grant-result",
          reqId,
          ok,
          ...(error !== undefined ? { error } : {})
        });
      } catch {
      }
    }
    cleanupPage();
    window.close();
  };

  const cancelGrant = (): void => {
    if (settled) {
      return;
    }
    settled = true;
    requestInFlight = false;
    requestSeq += 1;
    allowBtn.disabled = true;
    allowBtn.removeAttribute("aria-busy");
    cancelBtn.disabled = true;
    cancelBtn.setAttribute("aria-busy", "true");
    const error = hasOrigins || hasPermissions ? resolveDeniedError() : "已取消域名权限申请";
    void replyAndClose(false, error);
  };

  allowBtn.addEventListener("click", () => {
    if (settled || requestInFlight || !reqId || (!hasOrigins && !hasPermissions)) {
      return;
    }
    requestInFlight = true;
    const currentSeq = ++requestSeq;
    allowBtn.disabled = true;
    allowBtn.setAttribute("aria-busy", "true");
    cancelBtn.disabled = false;
    cancelBtn.removeAttribute("aria-busy");
    allowBtn.textContent = PERMISSION_GRANT_WAITING_BUTTON_TEXT;
    if (statusEl) {
      statusEl.setAttribute("role", "status");
      statusEl.dataset.error = "false";
      statusEl.textContent = PERMISSION_GRANT_WAITING_STATUS_TEXT;
      statusEl.hidden = false;
    }

    if (typeof globalThis.chrome?.permissions?.request !== "function") {
      showFailureState("当前环境不支持申请权限");
      return;
    }

    const requestPayload: { origins?: string[]; permissions?: string[] } = {};
    if (hasOrigins) {
      requestPayload.origins = origins;
    }
    if (hasPermissions) {
      requestPayload.permissions = permissions;
    }

    let requestTask: Promise<boolean>;
    try {
      requestTask = globalThis.chrome.permissions.request(requestPayload);
    } catch (error) {
      showFailureState(formatError(error));
      return;
    }

    void Promise.resolve(requestTask).then(
      (granted) => {
        if (settled || currentSeq !== requestSeq) {
          return;
        }
        if (granted) {
          settled = true;
          requestInFlight = false;
          cancelBtn.disabled = true;
          void replyAndClose(true);
          return;
        }
        showFailureState(resolveDeniedError());
      },
      (error) => {
        if (settled || currentSeq !== requestSeq) {
          return;
        }
        showFailureState(formatError(error));
      }
    );
  });

  cancelBtn.addEventListener("click", () => {
    cancelGrant();
  });
}

if (
  typeof document !== "undefined" &&
  typeof location !== "undefined" &&
  location.pathname.endsWith(`/${PERMISSION_GRANT_PAGE_PATH}`)
) {
  bindOverlayScrollbars(document.body, ".grant-origins");
  initPermissionGrantPage();
}
