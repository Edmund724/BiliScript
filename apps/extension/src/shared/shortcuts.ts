import {
  BROWSER_COMMAND_NAMES,
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTION_IDS,
  type BrowserCommandName,
  type ShortcutActionId,
  type ShortcutBindings
} from "@biliscript/core/shared/shortcut-defaults";

export {
  BROWSER_COMMAND_NAMES,
  DEFAULT_SHORTCUTS,
  SHORTCUT_ACTION_IDS,
  type BrowserCommandName,
  type ShortcutActionId,
  type ShortcutBindings
};

const MODIFIER_KEYS = new Set([
  "Control",
  "Shift",
  "Alt",
  "Meta",
  "OS",
  "AltGraph"
]);

const CODE_TO_KEY: Readonly<Record<string, string>> = Object.freeze({
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
  Space: "Space",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown"
});

const KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  " ": "Space",
  space: "Space",
  spacebar: "Space",
  arrowup: "Up",
  up: "Up",
  arrowdown: "Down",
  down: "Down",
  arrowleft: "Left",
  left: "Left",
  arrowright: "Right",
  right: "Right",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  comma: ",",
  period: ".",
  slash: "/",
  semicolon: ";",
  quote: "'",
  bracketleft: "[",
  bracketright: "]",
  backslash: "\\",
  minus: "-",
  equal: "=",
  backquote: "`"
});

const ALLOWED_PUNCTUATION = new Set([",", ".", "/", ";", "'", "[", "]", "\\", "-", "=", "`"]);

const FUNCTION_KEY_RE = /^F([1-9]|1[0-2])$/;

const SHORTCUT_RECORDING_SLOT = "__BILISCRIPT_SHORTCUT_RECORDING__";

declare global {
  var __BILISCRIPT_SHORTCUT_RECORDING__: boolean | undefined;
}

export function isShortcutRecordingActive(): boolean {
  return Boolean(globalThis[SHORTCUT_RECORDING_SLOT]);
}

export function setShortcutRecordingActive(active: boolean): void {
  globalThis[SHORTCUT_RECORDING_SLOT] = active;
}

export function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const tag = "tagName" in target && typeof target.tagName === "string" ? target.tagName.toUpperCase() : "";
  if (
    ("isContentEditable" in target && target.isContentEditable === true) ||
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT"
  ) {
    return true;
  }
  const ce =
    "getAttribute" in target && typeof target.getAttribute === "function"
      ? target.getAttribute("contenteditable")
      : null;
  if (ce === "" || ce === "true" || ce === "plaintext-only") return true;
  return Boolean(
    "closest" in target &&
      typeof target.closest === "function" &&
      target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")
  );
}

export interface ParsedShortcutCombo {
  mod: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  key: string;
}

export type CapturedShortcutResult =
  | { status: "ok"; combo: string }
  | { status: "ignore" }
  | { status: "cancel" }
  | { status: "clear" }
  | { status: "invalid"; reason: string };

export function isMacShortcutPlatform(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
}

export function isFunctionShortcutKey(key: string): boolean {
  return FUNCTION_KEY_RE.test(key);
}

function normalizePrimaryKeyToken(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length === 1) {
    const upper = trimmed.toUpperCase();
    if (/^[A-Z0-9]$/.test(upper) || ALLOWED_PUNCTUATION.has(trimmed)) {
      return upper;
    }
    return null;
  }
  const upper = trimmed.toUpperCase();
  if (FUNCTION_KEY_RE.test(upper)) {
    return upper;
  }
  const alias = KEY_ALIASES[trimmed.toLowerCase()];
  return alias ?? null;
}

function extractEventPrimaryKey(event: Pick<KeyboardEvent, "code" | "key">): string | null {
  const code = typeof event.code === "string" ? event.code : "";
  if (code) {
    if (/^Key[A-Z]$/.test(code)) {
      return code.slice(3);
    }
    if (/^Digit[0-9]$/.test(code)) {
      return code.slice(5);
    }
    if (/^Numpad[0-9]$/.test(code)) {
      return code.slice(6);
    }
    if (FUNCTION_KEY_RE.test(code)) {
      return code;
    }
    const mapped = CODE_TO_KEY[code];
    if (mapped) {
      return mapped;
    }
  }
  const key = typeof event.key === "string" ? event.key : "";
  if (!key) {
    return null;
  }
  return normalizePrimaryKeyToken(key);
}

function formatCanonicalCombo(parsed: ParsedShortcutCombo): string {
  const parts: string[] = [];
  if (parsed.mod) parts.push("Mod");
  if (parsed.ctrl) parts.push("Ctrl");
  if (parsed.alt) parts.push("Alt");
  if (parsed.shift) parts.push("Shift");
  if (parsed.meta) parts.push("Meta");
  parts.push(parsed.key);
  return parts.join("+");
}

function hasRequiredModifierOrFunctionKey(parsed: ParsedShortcutCombo): boolean {
  return parsed.mod || parsed.ctrl || parsed.alt || parsed.meta || isFunctionShortcutKey(parsed.key);
}

export function parseShortcutCombo(raw: unknown): ParsedShortcutCombo | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  const parts = trimmed.split("+").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) {
    return null;
  }
  const parsed: ParsedShortcutCombo = {
    mod: false,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    key: ""
  };
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === "mod" || lower === "cmdorctrl" || lower === "commandorcontrol" || lower === "primary") {
      parsed.mod = true;
      continue;
    }
    if (lower === "ctrl" || lower === "control" || lower === "macctrl") {
      parsed.ctrl = true;
      continue;
    }
    if (lower === "alt" || lower === "option" || lower === "opt") {
      parsed.alt = true;
      continue;
    }
    if (lower === "shift") {
      parsed.shift = true;
      continue;
    }
    if (lower === "meta" || lower === "cmd" || lower === "command" || lower === "win" || lower === "super") {
      parsed.meta = true;
      continue;
    }
    if (parsed.key) {
      return null;
    }
    const key = normalizePrimaryKeyToken(part);
    if (!key) {
      return null;
    }
    parsed.key = key;
  }
  if (!parsed.key || !hasRequiredModifierOrFunctionKey(parsed)) {
    return null;
  }
  return parsed;
}

export function normalizeShortcutCombo(raw: unknown): string | null {
  if (raw === "") {
    return "";
  }
  if (typeof raw !== "string") {
    return null;
  }
  if (!raw.trim()) {
    return "";
  }
  const parsed = parseShortcutCombo(raw);
  if (!parsed) {
    return null;
  }
  return formatCanonicalCombo(parsed);
}

export function normalizeShortcuts(raw: unknown): ShortcutBindings {
  const result: ShortcutBindings = { ...DEFAULT_SHORTCUTS };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return result;
  }
  const source = raw as Record<string, unknown>;
  for (const id of SHORTCUT_ACTION_IDS) {
    if (!(id in source)) {
      continue;
    }
    const normalized = normalizeShortcutCombo(source[id]);
    if (normalized !== null) {
      result[id] = normalized;
    }
  }
  return result;
}

export function resolveShortcuts(settings?: { shortcuts?: unknown } | null): ShortcutBindings {
  return normalizeShortcuts(settings?.shortcuts);
}

export function getShortcutBinding(
  settings: { shortcuts?: unknown } | null | undefined,
  actionId: ShortcutActionId
): string {
  const rawMap = settings?.shortcuts;
  if (rawMap && typeof rawMap === "object" && !Array.isArray(rawMap) && actionId in rawMap) {
    const normalized = normalizeShortcutCombo((rawMap as Record<string, unknown>)[actionId]);
    if (normalized !== null) {
      return normalized;
    }
  }
  return DEFAULT_SHORTCUTS[actionId];
}

export function matchShortcutEvent(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "isComposing" | "keyCode">,
  combo: string | ParsedShortcutCombo | null
): boolean {
  if (!combo || event.isComposing || event.key === "Process" || event.keyCode === 229) {
    return false;
  }
  const parsed = typeof combo === "string" ? parseShortcutCombo(combo) : combo;
  if (!parsed) {
    return false;
  }
  if (Boolean(event.altKey) !== parsed.alt || Boolean(event.shiftKey) !== parsed.shift) {
    return false;
  }
  const ctrl = Boolean(event.ctrlKey);
  const meta = Boolean(event.metaKey);
  if (parsed.mod) {
    if (parsed.ctrl) {
      if (!ctrl || !meta) {
        return false;
      }
    } else if (parsed.meta) {
      if (!meta || ctrl) {
        return false;
      }
    } else if (ctrl === meta) {
      return false;
    }
  } else {
    if (ctrl !== parsed.ctrl || meta !== parsed.meta) {
      return false;
    }
  }
  const eventKey = extractEventPrimaryKey(event);
  return eventKey === parsed.key;
}

export function areShortcutCombosEquivalent(
  a: string,
  b: string,
  isMac = isMacShortcutPlatform()
): boolean {
  const pa = parseShortcutCombo(a);
  const pb = parseShortcutCombo(b);
  if (!pa || !pb) {
    return false;
  }
  const aCtrl = pa.ctrl || (!isMac && pa.mod);
  const aMeta = pa.meta || (isMac && pa.mod);
  const bCtrl = pb.ctrl || (!isMac && pb.mod);
  const bMeta = pb.meta || (isMac && pb.mod);
  return (
    aCtrl === bCtrl &&
    aMeta === bMeta &&
    pa.alt === pb.alt &&
    pa.shift === pb.shift &&
    pa.key === pb.key
  );
}

const MAC_SYMBOL_KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  "↑": "Up",
  "↓": "Down",
  "←": "Left",
  "→": "Right",
  "⇞": "PageUp",
  "⇟": "PageDown",
  "↖": "Home",
  "↘": "End"
});

export interface BrowserCommandBinding {
  name: BrowserCommandName;
  shortcut: string;
  description?: string;
}

const BROWSER_COMMAND_NAME_SET = new Set<string>(BROWSER_COMMAND_NAMES);

export function isBrowserCommandName(value: unknown): value is BrowserCommandName {
  return typeof value === "string" && BROWSER_COMMAND_NAME_SET.has(value);
}

export function normalizeBrowserCommandShortcut(raw: unknown): string {
  if (typeof raw !== "string") {
    return "";
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  const direct = parseShortcutCombo(trimmed);
  if (direct) {
    return formatCanonicalCombo(direct);
  }
  let rest = trimmed;
  const parsed: ParsedShortcutCombo = {
    mod: false,
    ctrl: false,
    alt: false,
    shift: false,
    meta: false,
    key: ""
  };
  let matchedSymbol = true;
  while (matchedSymbol && rest.length > 0) {
    matchedSymbol = false;
    if (rest.startsWith("⌘")) {
      parsed.meta = true;
      rest = rest.slice(1).trimStart();
      matchedSymbol = true;
    } else if (rest.startsWith("⌃")) {
      parsed.ctrl = true;
      rest = rest.slice(1).trimStart();
      matchedSymbol = true;
    } else if (rest.startsWith("⌥")) {
      parsed.alt = true;
      rest = rest.slice(1).trimStart();
      matchedSymbol = true;
    } else if (rest.startsWith("⇧")) {
      parsed.shift = true;
      rest = rest.slice(1).trimStart();
      matchedSymbol = true;
    }
  }
  const keyToken = MAC_SYMBOL_KEY_ALIASES[rest] ?? normalizePrimaryKeyToken(rest);
  if (!keyToken) {
    return trimmed;
  }
  parsed.key = keyToken;
  if (!hasRequiredModifierOrFunctionKey(parsed)) {
    return trimmed;
  }
  return formatCanonicalCombo(parsed);
}

let cachedBrowserCommands: Partial<Record<BrowserCommandName, string>> = {};
let browserCommandsHydrated = false;

export function setCachedBrowserCommands(
  commands: ReadonlyArray<{ name?: string; shortcut?: string }>
): Partial<Record<BrowserCommandName, string>> {
  const next: Partial<Record<BrowserCommandName, string>> = {};
  for (const item of commands) {
    if (!isBrowserCommandName(item?.name)) {
      continue;
    }
    next[item.name] = normalizeBrowserCommandShortcut(item.shortcut);
  }
  cachedBrowserCommands = next;
  browserCommandsHydrated = true;
  return { ...cachedBrowserCommands };
}

export function getCachedBrowserCommands(): Partial<Record<BrowserCommandName, string>> {
  return { ...cachedBrowserCommands };
}

export function isBrowserCommandsHydrated(): boolean {
  return browserCommandsHydrated;
}

export function getBrowserCommandShortcut(name: BrowserCommandName): string {
  return cachedBrowserCommands[name] ?? "";
}

export function resetCachedBrowserCommands(): void {
  cachedBrowserCommands = {};
  browserCommandsHydrated = false;
}

export function findBrowserCommandConflict(
  commands: Partial<Record<BrowserCommandName, string>>,
  candidateCombo: string,
  isMac = isMacShortcutPlatform()
): BrowserCommandName | null {
  if (!candidateCombo) {
    return null;
  }
  for (const name of BROWSER_COMMAND_NAMES) {
    const existing = commands[name];
    if (existing && areShortcutCombosEquivalent(existing, candidateCombo, isMac)) {
      return name;
    }
  }
  return null;
}

export function eventToShortcutCombo(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "isComposing" | "keyCode">,
  isMac = isMacShortcutPlatform()
): CapturedShortcutResult {
  if (event.isComposing || event.key === "Process" || event.keyCode === 229) {
    return { status: "ignore" };
  }
  if (MODIFIER_KEYS.has(event.key)) {
    return { status: "ignore" };
  }
  const hasAnyModifier = Boolean(event.ctrlKey || event.altKey || event.shiftKey || event.metaKey);
  if (!hasAnyModifier) {
    if (event.key === "Escape") {
      return { status: "cancel" };
    }
    if (event.key === "Backspace" || event.key === "Delete") {
      return { status: "clear" };
    }
    if (event.key === "Tab" || event.key === "Enter") {
      return { status: "invalid", reason: "该按键不可设为快捷键" };
    }
  }
  if (event.key === "Escape" || event.key === "Tab" || event.key === "Enter" || event.key === "Backspace" || event.key === "Delete") {
    return { status: "invalid", reason: "该按键不可设为快捷键" };
  }
  const key = extractEventPrimaryKey(event);
  if (!key) {
    return { status: "invalid", reason: "该按键不支持设为快捷键" };
  }
  const parsed: ParsedShortcutCombo = {
    mod: isMac ? Boolean(event.metaKey) : Boolean(event.ctrlKey),
    ctrl: isMac ? Boolean(event.ctrlKey) : false,
    alt: Boolean(event.altKey),
    shift: Boolean(event.shiftKey),
    meta: isMac ? false : Boolean(event.metaKey),
    key
  };
  if (!hasRequiredModifierOrFunctionKey(parsed)) {
    return { status: "invalid", reason: "请搭配 Ctrl / Alt / ⌘，或使用 F1–F12 功能键" };
  }
  return { status: "ok", combo: formatCanonicalCombo(parsed) };
}

export function findShortcutConflict(
  bindings: ShortcutBindings,
  actionId: ShortcutActionId,
  candidateCombo: string,
  isMac = isMacShortcutPlatform()
): ShortcutActionId | null {
  if (!candidateCombo) {
    return null;
  }
  for (const id of SHORTCUT_ACTION_IDS) {
    if (id === actionId) {
      continue;
    }
    const existing = bindings[id];
    if (existing && areShortcutCombosEquivalent(existing, candidateCombo, isMac)) {
      return id;
    }
  }
  return null;
}

const DISPLAY_KEY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
  Space: "Space"
});

export function formatShortcutTokens(
  combo: string,
  isMac = isMacShortcutPlatform()
): string[] {
  const parsed = parseShortcutCombo(combo);
  if (!parsed) {
    return [];
  }
  const tokens: string[] = [];
  if (isMac) {
    if (parsed.ctrl) tokens.push("⌃");
    if (parsed.alt) tokens.push("⌥");
    if (parsed.shift) tokens.push("⇧");
    if (parsed.mod || parsed.meta) tokens.push("⌘");
  } else {
    if (parsed.mod || parsed.ctrl) tokens.push("Ctrl");
    if (parsed.alt) tokens.push("Alt");
    if (parsed.shift) tokens.push("Shift");
    if (parsed.meta) tokens.push("Win");
  }
  tokens.push(DISPLAY_KEY_LABELS[parsed.key] ?? parsed.key);
  return tokens;
}

export function formatShortcutLabel(
  combo: string,
  isMac = isMacShortcutPlatform()
): string {
  const tokens = formatShortcutTokens(combo, isMac);
  if (tokens.length === 0) {
    return "未设置";
  }
  return isMac ? tokens.join("") : tokens.join("+");
}

export function countCustomizedShortcuts(bindings: ShortcutBindings): number {
  let count = 0;
  for (const id of SHORTCUT_ACTION_IDS) {
    if (bindings[id] !== DEFAULT_SHORTCUTS[id]) {
      count += 1;
    }
  }
  return count;
}

export function toShortcutOverrides(bindings: ShortcutBindings): Partial<ShortcutBindings> {
  const overrides: Partial<ShortcutBindings> = {};
  for (const id of SHORTCUT_ACTION_IDS) {
    if (bindings[id] !== DEFAULT_SHORTCUTS[id]) {
      overrides[id] = bindings[id];
    }
  }
  return overrides;
}
