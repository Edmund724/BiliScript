import { state } from "../state/page-state.js";
import { ids } from "../shared/dom-ids.js";
import { activeById, isReaderDetached } from "../shared/active-host.js";
import { READING_HEADER_ICONS } from "./reading-header-icons.js";

const THEME_TITLES = {
  light: "浅色",
  dark: "深色"
} as const;

export function themeButtonView(theme: string, mode?: string): { icon: string; title: string } {
  const dark = theme === "dark";
  const resolvedLabel = THEME_TITLES[dark ? "dark" : "light"];
  let title: string = resolvedLabel;
  if (mode === "bilibili") {
    title = `跟随当前站点（${resolvedLabel}）`;
  } else if (mode === "system") {
    title = `跟随系统（${resolvedLabel}）`;
  }
  return {
    icon: dark ? READING_HEADER_ICONS.themeDark : READING_HEADER_ICONS.theme,
    title
  };
}

let lastApplied: string | null = null;

export function syncReaderHeaderActionButtons(): void {
  const themeBtn = activeById(ids.readingThemeSelect);
  if (themeBtn) {
    themeBtn.hidden = state.settings?.showReaderThemeButton === false;
  }
  const detachBtn = activeById(ids.readingDetachBtn, "button");
  if (detachBtn) {
    const detached = isReaderDetached();
    const detachedMode = detached ? state.reader.readingDetachedMode : null;
    const showInHeader = state.settings?.showReaderDetachButton !== false;
    detachBtn.hidden = detached ? detachedMode === "pip" : !showInHeader;
  }
}

export function refreshThemeButton(): void {
  const button = activeById(ids.readingThemeSelect);
  if (!button) {
    return;
  }
  button.hidden = state.settings?.showReaderThemeButton === false;
  const theme = state.reader.readingTheme;
  const mode = state.reader.readingThemeMode;
  const key = `${mode}:${theme}`;
  if (key === lastApplied) {
    return;
  }
  lastApplied = key;
  const view = themeButtonView(theme, mode);
  button.innerHTML = view.icon;
  button.title = `主题：${view.title}`;
  button.setAttribute("aria-label", `主题：${view.title}`);
}
