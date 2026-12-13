import { logWarnAlways } from "@biliscript/core/shared/logging";
import {
  renderUnsupportedPageToast,
  UNSUPPORTED_PAGE_TOAST_DURATION_MS,
  UNSUPPORTED_PAGE_TOAST_EXIT_MS
} from "../shared/page-toast.js";
import { isToastEligibleHostPage } from "@biliscript/reader/shared/site";

export {
  isToastEligibleHostPage,
  renderUnsupportedPageToast,
  UNSUPPORTED_PAGE_TOAST_DURATION_MS,
  UNSUPPORTED_PAGE_TOAST_EXIT_MS
};

export const UNSUPPORTED_PAGE_BADGE_TEXT = "!";
export const UNSUPPORTED_PAGE_ACTION_TITLE =
  "BiliScript｜当前页面不支持，请前往 B 站或 YouTube 视频页";
export const UNSUPPORTED_PAGE_TOAST_MESSAGE =
  "当前页面打不开文摘面板，请前往 B 站或 YouTube 视频页";

const BADGE_BACKGROUND_COLOR = "#D92D20";

export async function applyUnsupportedPageFeedback(tabId: number): Promise<void> {
  const steps: Array<() => unknown> = [
    () => chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE_BACKGROUND_COLOR }),
    () => chrome.action.setBadgeText({ tabId, text: UNSUPPORTED_PAGE_BADGE_TEXT }),
    () => chrome.action.setTitle({ tabId, title: UNSUPPORTED_PAGE_ACTION_TITLE })
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      logWarnAlways("[BILISCRIPT] unsupported-page badge/title feedback failed", error);
    }
  }
}

export async function clearUnsupportedPageFeedback(tabId: number): Promise<void> {
  const steps: Array<() => unknown> = [
    () => chrome.action.setBadgeText({ tabId, text: "" }),
    () => chrome.action.setTitle({ tabId, title: "" })
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      logWarnAlways("[BILISCRIPT] unsupported-page feedback clear failed", error);
    }
  }
}

export async function showUnsupportedPageToast(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    func: renderUnsupportedPageToast,
    args: [UNSUPPORTED_PAGE_TOAST_MESSAGE, UNSUPPORTED_PAGE_TOAST_DURATION_MS]
  });
}
