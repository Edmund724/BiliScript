import type { NativeVideoStateSnapshot } from "./native-video-state.js";

export const CHAT_NATIVE_VIDEO_ACTIVE_NOTICE = "已开启原生看片：Token 消耗较高，仅公开视频可用";

export interface ChatNativeVideoBarElements {
  bar: HTMLElement | null;
  toggle: HTMLButtonElement | null;
  reason: HTMLElement | null;
  notice: HTMLElement | null;
}

export function syncChatNativeVideoBar(
  elements: ChatNativeVideoBarElements,
  nativeVideo?: NativeVideoStateSnapshot
): void {
  const { bar, toggle, reason, notice } = elements;
  if (!bar || !toggle) {
    return;
  }
  const eligibility = nativeVideo?.chatEligibility ?? nativeVideo?.eligibility;
  if (!eligibility || !eligibility.visible) {
    bar.hidden = true;
    toggle.disabled = false;
    toggle.setAttribute("aria-disabled", "false");
    toggle.setAttribute("aria-pressed", "false");
    toggle.classList.remove("is-active", "is-disabled");
    toggle.removeAttribute("title");
    if (reason) {
      reason.hidden = true;
      reason.textContent = "";
    }
    if (notice) {
      notice.hidden = true;
    }
    return;
  }

  bar.hidden = false;
  if (!eligibility.eligible) {
    toggle.disabled = true;
    toggle.setAttribute("aria-disabled", "true");
    toggle.setAttribute("aria-pressed", "false");
    toggle.classList.remove("is-active");
    toggle.classList.add("is-disabled");
    toggle.title = eligibility.reasonText;
    if (reason) {
      reason.hidden = false;
      reason.textContent = eligibility.reasonText;
    }
    if (notice) {
      notice.hidden = true;
    }
    return;
  }

  const enabled = Boolean(nativeVideo?.enabled);
  toggle.disabled = false;
  toggle.setAttribute("aria-disabled", "false");
  toggle.setAttribute("aria-pressed", enabled ? "true" : "false");
  toggle.classList.remove("is-disabled");
  toggle.classList.toggle("is-active", enabled);
  toggle.title = enabled ? "关闭原生看片" : "开启原生看片";
  if (reason) {
    reason.hidden = true;
    reason.textContent = "";
  }
  if (notice) {
    notice.hidden = !enabled;
    notice.textContent = CHAT_NATIVE_VIDEO_ACTIVE_NOTICE;
  }
}
