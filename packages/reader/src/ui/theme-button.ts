import { state } from "../state/page-state.js";
import { ids } from "../shared/dom-ids.js";
import { activeById, isReaderDetached } from "../shared/active-host.js";
import { READING_HEADER_ICONS } from "./reading-header-icons.js";

export type FollowThemeMode = "bilibili" | "system";
export type ReaderHeaderThemeMode = FollowThemeMode | "light" | "dark";

export interface ThemeButtonView {
  icon: string;
  title: string;
  nextMode: ReaderHeaderThemeMode;
  nextLabel: string;
  ariaLabel: string;
}

const THEME_TITLES = {
  light: "浅色",
  dark: "深色"
} as const;

const MODE_LABELS: Record<ReaderHeaderThemeMode, string> = {
  bilibili: "跟随当前站点",
  system: "跟随系统",
  light: "浅色",
  dark: "深色"
};

let lastFollowMode: FollowThemeMode = "bilibili";
let cycleReturnAfterTheme: "light" | "dark" | null = null;

function oppositeTheme(theme: string): "light" | "dark" {
  return theme === "dark" ? "light" : "dark";
}

function normalizeResolvedTheme(theme: string): "light" | "dark" {
  return theme === "dark" ? "dark" : "light";
}

function normalizeButtonMode(theme: string, mode?: string): ReaderHeaderThemeMode {
  if (mode === "bilibili" || mode === "system" || mode === "light" || mode === "dark") {
    return mode;
  }
  return normalizeResolvedTheme(theme);
}

export function observeThemeMode(
  mode: string | undefined,
  options: { resetCycle?: boolean } = {}
): void {
  if (mode === "bilibili" || mode === "system") {
    lastFollowMode = mode;
    cycleReturnAfterTheme = null;
    return;
  }
  if (options.resetCycle) {
    cycleReturnAfterTheme = null;
  }
}

export function resetThemeButtonCycleState(): void {
  lastFollowMode = "bilibili";
  cycleReturnAfterTheme = null;
  lastApplied = null;
  lastAppliedButton = null;
}

export function peekNextThemeMode(theme: string, mode?: string): ReaderHeaderThemeMode {
  const currentMode = normalizeButtonMode(theme, mode);
  if (currentMode === "bilibili" || currentMode === "system") {
    return oppositeTheme(theme);
  }
  if (cycleReturnAfterTheme === currentMode) {
    return lastFollowMode;
  }
  return oppositeTheme(currentMode);
}

export function advanceThemeMode(theme: string, mode?: string): ReaderHeaderThemeMode {
  const currentMode = normalizeButtonMode(theme, mode);
  if (currentMode === "bilibili" || currentMode === "system") {
    const resolved = normalizeResolvedTheme(theme);
    lastFollowMode = currentMode;
    cycleReturnAfterTheme = resolved;
    return oppositeTheme(resolved);
  }
  if (cycleReturnAfterTheme === currentMode) {
    cycleReturnAfterTheme = null;
    return lastFollowMode;
  }
  const next = oppositeTheme(currentMode);
  cycleReturnAfterTheme = next;
  return next;
}

export function themeButtonView(theme: string, mode?: string): ThemeButtonView {
  const dark = theme === "dark";
  const resolvedLabel = THEME_TITLES[dark ? "dark" : "light"];
  let title: string = resolvedLabel;
  if (mode === "bilibili") {
    title = `跟随当前站点（${resolvedLabel}）`;
  } else if (mode === "system") {
    title = `跟随系统（${resolvedLabel}）`;
  }
  const nextMode = peekNextThemeMode(theme, mode);
  const nextLabel = MODE_LABELS[nextMode];
  const ariaLabel = `主题：${title}，点击切换${nextLabel}`;
  return {
    icon: dark ? READING_HEADER_ICONS.themeDark : READING_HEADER_ICONS.theme,
    title,
    nextMode,
    nextLabel,
    ariaLabel
  };
}

let lastApplied: string | null = null;
let lastAppliedButton: HTMLElement | null = null;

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

export function refreshThemeButton(options?: { force?: boolean }): void {
  const button = activeById(ids.readingThemeSelect);
  if (!button) {
    return;
  }
  button.hidden = state.settings?.showReaderThemeButton === false;
  const theme = state.reader.readingTheme;
  const mode = state.reader.readingThemeMode;
  observeThemeMode(mode);
  const view = themeButtonView(theme, mode);
  const normalizedMode = normalizeButtonMode(theme, mode);
  const key = `${normalizedMode}:${theme}:${view.nextMode}`;
  if (!options?.force && button === lastAppliedButton && key === lastApplied) {
    return;
  }
  lastApplied = key;
  lastAppliedButton = button;
  button.innerHTML = view.icon;
  if (button.classList.contains("biliscript-reading-chat-more-item")) {
    const label = button.ownerDocument.createElement("span");
    label.textContent = "切换主题";
    button.append(label);
  }
  button.title = view.ariaLabel;
  button.setAttribute("aria-label", view.ariaLabel);
  button.dataset.themeMode = normalizedMode;
  button.dataset.nextThemeMode = view.nextMode;
}
