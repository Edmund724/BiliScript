import { isReaderViewOpen, state } from "@biliscript/reader/state/page-state";
import { activateListboxOption } from "./listbox-selection.js";
import {
  activeById,
  getActiveReaderDocument,
  isReaderDetached,
  onActiveHostChange,
} from "@biliscript/reader/shared/active-host";
import { getRuntimeCapabilities, isNativeSidePanelHost } from "../shared/runtime-capabilities.js";
import { isElementNode, resolveNodeDocument, safeRemoveListener } from "@biliscript/reader/shared/cross-doc";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import {
  formatShortcutTokens,
  getBrowserCommandShortcut,
  resolveShortcuts,
  setCachedBrowserCommands,
  type BrowserCommandName,
  type ShortcutActionId,
  type ShortcutBindings
} from "../shared/shortcuts.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { formatClock } from "@biliscript/core/shared/clock-text";
import { normalizeChapters } from "@biliscript/core/subtitle/chapters";
import { shouldShowHoursInNote } from "@biliscript/core/notes/section-lines";
import {
  copyCurrentVideoNote,
  dispatchNoteExport
} from "../notes/export-actions.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { activateScriptTab } from "./script-tab-activation.js";
import { requestUiCommand } from "./event-bus.js";
import { jumpReadingTarget } from "./sync.js";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { advanceThemeMode, themeButtonView } from "@biliscript/reader/ui/theme-button";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerExit
} from "@biliscript/reader/ui/trigger-motion";
import { ensureReaderShell } from "./lazy-shell.js";
import { ensureReaderDomain } from "./lazy-reader.js";
import { ensureReaderChatTab, type ChatThinkingControls } from "./chat/lazy-tab.js";

const COMMAND_PALETTE_ID = "biliscript-command-palette";
const MAX_SUBTITLE_MATCHES = 8;

export interface CommandPaletteItem {
  id: string;
  group: string;
  title: string;
  subtitle?: string;
  keywords?: string;
  kbd?: string[];
  badge?: string;
  run: () => void | Promise<void | string>;
}

function shortcutKbdProp(
  bindings: ShortcutBindings,
  actionId: ShortcutActionId
): Pick<CommandPaletteItem, "kbd"> {
  const tokens = formatShortcutTokens(bindings[actionId]);
  return tokens.length > 0 ? { kbd: tokens } : {};
}

function browserCommandKbdProp(
  command: BrowserCommandName
): Pick<CommandPaletteItem, "kbd"> {
  const tokens = formatShortcutTokens(getBrowserCommandShortcut(command));
  return tokens.length > 0 ? { kbd: tokens } : {};
}

export function parseTimestampQuery(raw: string): number | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    return null;
  }
  const colonMatch = trimmed.match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
  if (colonMatch) {
    if (colonMatch[3] !== undefined) {
      const h = Number(colonMatch[1]);
      const m = Number(colonMatch[2]);
      const s = Number(colonMatch[3]);
      if (m < 60 && s < 60) {
        return h * 3600 + m * 60 + s;
      }
      return null;
    }
    const m = Number(colonMatch[1]);
    const s = Number(colonMatch[2]);
    if (s < 60) {
      return m * 60 + s;
    }
    return null;
  }
  const secMatch = trimmed.match(/^(\d{1,5})(?:s|S|秒)$/);
  if (secMatch) {
    return Number(secMatch[1]);
  }
  return null;
}

export function scoreFuzzyMatch(query: string, ...fields: Array<string | undefined>): number {
  const q = String(query || "").trim().toLowerCase();
  if (!q) {
    return 1;
  }
  const tokens = q.split(/\s+/).filter(Boolean);
  const haystack = fields
    .map((f) => String(f || "").toLowerCase())
    .join(" ");
  if (!haystack) {
    return 0;
  }

  let totalScore = 0;
  for (const token of tokens) {
    const directIdx = haystack.indexOf(token);
    if (directIdx !== -1) {
      totalScore += 100 - Math.min(directIdx, 80);
      continue;
    }
    let hi = 0;
    let matched = 0;
    let streak = 0;
    let bonus = 0;
    for (let ti = 0; ti < token.length; ti += 1) {
      const ch = token[ti];
      if (ch === undefined) {
        continue;
      }
      const found = haystack.indexOf(ch, hi);
      if (found === -1) {
        return 0;
      }
      if (found === hi) {
        streak += 1;
        bonus += streak * 3;
      } else {
        streak = 0;
      }
      hi = found + 1;
      matched += 1;
    }
    if (matched === token.length) {
      totalScore += 20 + bonus;
    }
  }
  return totalScore;
}

function thinkingCommands(controls: ChatThinkingControls | undefined): CommandPaletteItem[] {
  if (!controls) return [];
  const view = controls.getThinkingView();
  if (!view) return [];
  return view.entries.map((choice) => ({
    id: `thinking-${choice.level}`,
    group: "聊天思考强度",
    title: `切换聊天思考强度：${choice.label}`,
    keywords: `thinking ${choice.level} ${choice.label}强度`,
    ...(choice.effective ? { badge: "生效中" } : {}),
    run: async () => {
      const entry = controls.getThinkingView()?.entries.find(item => item.level === choice.level);
      if (!entry) return "当前模型已变更，请重新选择聊天思考强度。";
      const error = entry.writesPreference ? await controls.setThinkingLevel(entry.level) : undefined;
      return error ?? `聊天思考强度已设为「${entry.label}」`;
    }
  }));
}

async function jumpToSubtitleTime(seconds: number): Promise<void> {
  await activateScriptTab("subtitle", { consumeIntent: false });
  jumpReadingTarget(seconds);
}

function buildStaticCommands(): CommandPaletteItem[] {
  const shortcuts = resolveShortcuts(state.settings);
  const capabilities = getRuntimeCapabilities();
  const themeView = themeButtonView(state.reader.readingTheme, state.reader.readingThemeMode);

  const commands: CommandPaletteItem[] = [
    {
      id: "overview-generate",
      group: "AI 与摘要",
      title: "生成章节摘要",
      subtitle: "切换到概览并生成视频简介与章节摘要",
      keywords: "overview summary chapter 概览 章节 摘要 总结",
      ...browserCommandKbdProp("generate-overview"),
      run: async () => {
        await activateScriptTab("overview", { consumeIntent: false });
        const reader = await ensureReaderDomain();
        void reader.triggerReaderOverviewGeneration({ forceRefresh: false, manual: true });
      }
    },
    {
      id: "overview-refresh",
      group: "AI 与摘要",
      title: "重新生成章节摘要",
      subtitle: "忽略缓存，重新生成当前视频章节摘要",
      keywords: "overview refresh regenerate 重新 生成 章节 摘要",
      run: async () => {
        await activateScriptTab("overview", { consumeIntent: false });
        const reader = await ensureReaderDomain();
        void reader.triggerReaderOverviewGeneration({ forceRefresh: true, manual: true });
      }
    },
    {
      id: "note-generate",
      group: "AI 与摘要",
      title: "生成视频笔记",
      subtitle: "切换至 AI 对话并按当前预设生成结构化视频笔记",
      keywords: "video note markdown ai summary 生成 视频笔记 笔记 预设",
      ...shortcutKbdProp(shortcuts, "generateVideoNote"),
      run: async () => {
        await activateScriptTab("chat", { consumeIntent: false });
        const chat = await ensureReaderChatTab();
        await chat.runVideoNotePrompt();
      }
    },
    {
      id: "chat-new-conversation",
      group: "AI 与摘要",
      title: "开启新会话",
      subtitle: "切换至 AI 对话并开启一段新对话",
      keywords: "new chat conversation reset session 新建 开启 新会话 新对话 重置",
      run: async () => {
        await activateScriptTab("chat", { consumeIntent: false });
        const chat = await ensureReaderChatTab();
        await chat.startNewChatConversation();
      }
    },
    {
      id: "chat-open-history",
      group: "AI 与摘要",
      title: "历史对话",
      subtitle: "切换至 AI 对话并打开历史记录列表",
      keywords: "chat history conversations list 历史 对话 记录 会话",
      run: async () => {
        await activateScriptTab("chat", { consumeIntent: false });
        const chat = await ensureReaderChatTab();
        await chat.openChatHistoryPopover();
      }
    },
    ...(capabilities.supportsScreenshot
      ? [
          {
            id: "chat-screenshot-ask",
            group: "AI 与摘要",
            title: "截图提问",
            subtitle: "截取当前页面区域并带入 AI 对话提问",
            keywords: "screenshot capture crop image chat ask 截图 截屏 框选 提问 图片",
            run: async () => {
              closeCommandPalette({ restoreFocus: false, immediate: true });
              await activateScriptTab("chat", { consumeIntent: false });
              const chat = await ensureReaderChatTab();
              void chat.startChatScreenshot();
            }
          }
        ]
      : []),
    {
      id: "subtitle-focus-search",
      group: "字幕跳转",
      title: "搜索并跳转字幕",
      subtitle: "聚焦字幕搜索框，或直接在此输入关键词 / 时间戳",
      keywords: "subtitle search jump seek 字幕 搜索 跳转",
      ...shortcutKbdProp(shortcuts, "subtitleSearch"),
      run: async () => {
        await activateScriptTab("subtitle", { consumeIntent: false });
        const input = activeById(ids.readingSearchInput, "input");
        input?.focus({ preventScroll: true });
        input?.select();
      }
    },
    {
      id: "subtitle-toggle-loop",
      group: "字幕跳转",
      title: "复读当前句 / 退出复读",
      subtitle: "将当前播放字幕句锁入单句 AB 循环，再次触发退出复读",
      keywords: "subtitle loop ab repeat 字幕 复读 单句 循环 精听",
      ...shortcutKbdProp(shortcuts, "toggleSubtitleLoop"),
      run: async () => {
        const reader = await ensureReaderDomain();
        const res = await reader.toggleCurrentSubtitleLoop();
        return res.message;
      }
    },
    {
      id: "note-copy",
      group: "笔记导出",
      title: "复制模板笔记（Markdown）",
      subtitle: "按自定义模板渲染并复制当前视频笔记",
      keywords: "export note markdown copy 导出 笔记 复制 模板",
      ...shortcutKbdProp(shortcuts, "copyNote"),
      run: async () => {
        const ok = await copyCurrentVideoNote();
        return ok ? "已复制模板笔记" : "复制失败：请检查剪贴板权限";
      }
    },
    {
      id: "note-download",
      group: "笔记导出",
      title: "下载 Markdown 笔记（.md）",
      subtitle: "按自定义模板导出当前视频为 .md 文件",
      keywords: "export note markdown download file 下载 导出 笔记",
      ...shortcutKbdProp(shortcuts, "downloadNote"),
      run: async () => {
        const res = await dispatchNoteExport({ target: "download" });
        return res.ok ? "已导出 Markdown 文件" : res.error || "导出失败：当前暂无内容";
      }
    },
    {
      id: "note-obsidian",
      group: "笔记导出",
      title: "写入 Obsidian 笔记",
      subtitle: "通过 obsidian:// URI 创建笔记（超长自动走剪贴板回退）",
      keywords: "obsidian uri clipper vault 导出 写入 笔记",
      ...shortcutKbdProp(shortcuts, "exportObsidian"),
      run: async () => {
        const res = await dispatchNoteExport({ target: "obsidian" });
        if (!res.ok) {
          return res.error || "唤起 Obsidian 失败";
        }
        return res.usedClipboardFallback
          ? "笔记较长，已复制并唤起 Obsidian"
          : "已唤起 Obsidian 写入笔记";
      }
    },
    {
      id: "note-template-settings",
      group: "笔记导出",
      title: "编辑笔记导出模板与 Obsidian 配置",
      subtitle: "打开设置页中的 Markdown 模板编辑器",
      keywords: "template obsidian settings 模板 设置 笔记 导出",
      run: () => {
        requestUiCommand("open-settings", { target: "note-export" });
      }
    },
    ...thinkingCommands(runtime?.thinking),
    {
      id: "open-settings",
      group: "界面与设置",
      title: "打开设置",
      subtitle: "配置模型平台、字幕翻译、导出模板与外观",
      keywords: "settings preferences options config 设置 偏好 配置",
      ...shortcutKbdProp(shortcuts, "openSettings"),
      run: () => {
        requestUiCommand("open-settings");
      }
    },
    ...(capabilities.supportsShortcuts
      ? [
          {
            id: "open-shortcuts-settings",
            group: "界面与设置",
            title: "自定义快捷键",
            subtitle: "查看并修改全部快捷键绑定",
            keywords: "shortcuts hotkeys keybindings keyboard 快捷键 按键 绑定 设置",
            run: () => {
              requestUiCommand("open-settings", { target: "shortcuts" });
            }
          }
        ]
      : []),
    {
      id: "toggle-theme",
      group: "界面与设置",
      title: `切换为${themeView.nextLabel}主题`,
      keywords: "theme dark light 主题 深色 浅色 跟随 系统 站点 外观",
      ...shortcutKbdProp(shortcuts, "toggleTheme"),
      run: async () => {
        const reader = await ensureReaderDomain();
        const next = advanceThemeMode(state.reader.readingTheme, state.reader.readingThemeMode);
        reader.updateReaderPreferences({ readerTheme: next }, { persist: true });
      }
    },
    ...(capabilities.supportsDetachedWindow
      ? [
          {
            id: "toggle-detached-window",
            group: "界面与设置",
            title: isReaderDetached() ? "归位回页面" : "弹出独立窗口",
            subtitle: isReaderDetached() ? "将文摘窗口归位回当前视频页" : "在独立小窗中打开文摘面板",
            keywords: "detach popout redock window 独立窗口 弹出 归位 小窗",
            ...shortcutKbdProp(shortcuts, "toggleDetachedWindow"),
            run: async () => {
              const shell = await ensureReaderShell();
              if (isReaderDetached()) {
                await shell.redockReaderShell();
              } else {
                await shell.detachReaderShell();
              }
            }
          }
        ]
      : []),
    {
      id: "toggle-reader",
      group: "界面与设置",
      title: "收起文摘侧边栏",
      keywords: "close exit hide reader sidebar 关闭 收起 退出 侧边栏",
      ...browserCommandKbdProp("toggle-reader"),
      run: async () => {
        if (isNativeSidePanelHost()) {
          window.close();
          return;
        }
        const shell = await ensureReaderShell();
        await shell.exitReaderShell({ reason: "manual" });
      }
    }
  ];

  return commands;
}

function buildDynamicJumpCommands(query: string): CommandPaletteItem[] {
  const results: CommandPaletteItem[] = [];
  const body = Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
  const chapters = normalizeChapters(state.clip.chapters || []);
  const hours = shouldShowHoursInNote(state.clip, body) ? "always" : "never";
  const trimmed = String(query || "").trim();

  const parsedSec = parseTimestampQuery(trimmed);
  if (parsedSec !== null) {
    const stamp = formatClock(parsedSec, { hours });
    results.push({
      id: `jump-time-${parsedSec}`,
      group: "跳转指定时间",
      title: `跳转到 ${stamp}`,
      subtitle: "切换至字幕并跳转播放器进度",
      kbd: [stamp],
      run: () => jumpToSubtitleTime(parsedSec)
    });
  }

  if (!trimmed) {
    chapters.slice(0, 3).forEach((ch, idx) => {
      const stamp = formatClock(ch.from, { hours });
      results.push({
        id: `jump-chapter-${idx}`,
        group: "章节直达",
        title: ch.title,
        subtitle: "跳转到该章节起始字幕",
        kbd: [stamp],
        run: () => jumpToSubtitleTime(ch.from)
      });
    });
    return results;
  }

  for (const [i, ch] of chapters.entries()) {
    const score = scoreFuzzyMatch(trimmed, ch.title);
    if (score > 0) {
      const stamp = formatClock(ch.from, { hours });
      results.push({
        id: `jump-chapter-match-${i}`,
        group: "跳转章节 / 字幕",
        title: ch.title,
        subtitle: "章节",
        kbd: [stamp],
        run: () => jumpToSubtitleTime(ch.from)
      });
    }
  }

  if (body.length > 0 && trimmed.length >= 1) {
    const matchedSubtitles: Array<{ idx: number; from: number; text: string; score: number }> = [];
    for (let i = 0; i < body.length; i += 1) {
      const text = String(body[i]?.content || "").trim();
      if (!text) continue;
      const score = scoreFuzzyMatch(trimmed, text);
      if (score > 0) {
        matchedSubtitles.push({
          idx: i,
          from: Number(body[i]?.from) || 0,
          text,
          score
        });
      }
    }
    matchedSubtitles.sort((a, b) => b.score - a.score || a.idx - b.idx);
    for (const item of matchedSubtitles.slice(0, MAX_SUBTITLE_MATCHES)) {
      const stamp = formatClock(item.from, { hours });
      results.push({
        id: `jump-sub-${item.idx}`,
        group: "跳转字幕",
        title: item.text,
        kbd: [stamp],
        run: () => jumpToSubtitleTime(item.from)
      });
    }
  }

  return results;
}

export function resolveCommandPaletteItems(query: string): CommandPaletteItem[] {
  const trimmed = String(query || "").trim();
  const staticItems = buildStaticCommands();
  const dynamicItems = buildDynamicJumpCommands(trimmed);

  if (!trimmed) {
    return [...staticItems, ...dynamicItems];
  }

  const scoredStatic = staticItems
    .map((item) => ({
      item,
      score: scoreFuzzyMatch(trimmed, item.title, item.subtitle, item.keywords, item.group)
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);

  return [...dynamicItems, ...scoredStatic];
}

interface PaletteRuntime {
  thinking?: ChatThinkingControls;
  dialog: HTMLDialogElement;
  input: HTMLInputElement;
  list: HTMLElement;
  statusEl: HTMLElement;
  items: CommandPaletteItem[];
  buttons: HTMLButtonElement[];
  activeIndex: number;
  executing: boolean;
  execGen: number;
  statusTimer: ReturnType<typeof setTimeout> | null;
  returnFocusEl: HTMLElement | null;
}

let runtime: PaletteRuntime | null = null;
let fallbackEscBound = false;

function isNativeModalDialog(dialog: HTMLDialogElement): boolean {
  return typeof dialog.showModal === "function";
}

function isDialogOpen(dialog: HTMLDialogElement | null | undefined): boolean {
  if (!dialog) {
    return false;
  }
  try {
    return Boolean(dialog.open || dialog.hasAttribute("open"));
  } catch {
    return false;
  }
}

function onFallbackEscKeyDown(event: KeyboardEvent): void {
  if (!runtime || !isDialogOpen(runtime.dialog)) {
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeCommandPalette();
  }
}

function renderList(rt: PaletteRuntime): void {
  const { list, items, activeIndex } = rt;
  if (items.length === 0) {
    rt.buttons = [];
    list.innerHTML = `<div class="biliscript-cmd-empty">未找到匹配的命令或字幕</div>`;
    rt.input.removeAttribute("aria-activedescendant");
    return;
  }

  const parts: string[] = [];
  let lastGroup = "";
  items.forEach((item, idx) => {
    if (item.group !== lastGroup) {
      lastGroup = item.group;
      parts.push(`<div class="biliscript-cmd-group" role="presentation">${escapeHtml(item.group)}</div>`);
    }
    const isActive = idx === activeIndex;
    const optionId = `${COMMAND_PALETTE_ID}-opt-${idx}`;
    const kbdHtml =
      item.kbd && item.kbd.length > 0
        ? `<span class="biliscript-cmd-kbds" aria-hidden="true">${item.kbd
            .map((key) => `<kbd class="biliscript-cmd-kbd">${escapeHtml(key)}</kbd>`)
            .join("")}</span>`
        : "";
    const badgeHtml = item.badge
      ? `<span class="biliscript-cmd-badge">${escapeHtml(item.badge)}</span>`
      : "";
    const subHtml = item.subtitle
      ? `<span class="biliscript-cmd-item-sub">${escapeHtml(item.subtitle)}</span>`
      : "";
    parts.push(
      `<button id="${optionId}" type="button" role="option" tabindex="-1" aria-selected="${isActive ? "true" : "false"}"` +
        ` class="biliscript-cmd-item${isActive ? " is-active" : ""}" data-cmd-index="${idx}">` +
        `<span class="biliscript-cmd-item-copy">` +
        `<span class="biliscript-cmd-item-title">${escapeHtml(item.title)}</span>` +
        subHtml +
        `</span>` +
        `<span class="biliscript-cmd-item-meta">${badgeHtml}${kbdHtml}</span>` +
        `</button>`
    );
  });

  list.innerHTML = parts.join("");
  rt.buttons = Array.from(list.querySelectorAll<HTMLButtonElement>(".biliscript-cmd-item"));
  const activeOptionId = `${COMMAND_PALETTE_ID}-opt-${activeIndex}`;
  rt.input.setAttribute("aria-activedescendant", activeOptionId);
}

function setActiveIndex(rt: PaletteRuntime, nextIndex: number, source: "keyboard" | "pointer" = "keyboard"): void {
  if (rt.items.length === 0) {
    rt.activeIndex = -1;
    rt.input.removeAttribute("aria-activedescendant");
    return;
  }
  const len = rt.items.length;
  const wrapped = ((nextIndex % len) + len) % len;
  const button = activateListboxOption(rt.buttons, rt.activeIndex, wrapped, source);
  if (!button) return;
  rt.activeIndex = wrapped;
  rt.input.setAttribute("aria-activedescendant", button.id);
}

function showPaletteStatus(rt: PaletteRuntime, message: string): void {
  if (rt.statusTimer !== null) {
    clearTimeout(rt.statusTimer);
    rt.statusTimer = null;
  }
  rt.statusEl.textContent = message;
  rt.statusEl.hidden = !message;
}

async function executeActiveItem(rt: PaletteRuntime, index: number): Promise<void> {
  if (rt.executing || rt.statusTimer !== null || !isDialogOpen(rt.dialog)) {
    return;
  }
  const item = rt.items[index];
  if (!item) {
    return;
  }
  const gen = ++rt.execGen;
  rt.executing = true;
  try {
    const feedback = await item.run();
    if (runtime !== rt || rt.execGen !== gen || !isDialogOpen(rt.dialog)) {
      return;
    }
    if (typeof feedback === "string" && feedback.trim()) {
      showPaletteStatus(rt, feedback.trim());
      rt.statusTimer = setTimeout(() => {
        rt.statusTimer = null;
        if (runtime === rt && rt.execGen === gen) {
          rt.executing = false;
        }
        closeCommandPalette({ restoreFocus: false });
      }, 650);
      return;
    }
  } catch {
    if (runtime === rt && rt.execGen === gen) {
      rt.executing = false;
      if (isDialogOpen(rt.dialog)) {
        showPaletteStatus(rt, "执行失败，请重试");
      }
    }
    return;
  }
  rt.executing = false;
  closeCommandPalette({ restoreFocus: false });
}

function ensurePaletteDom(): PaletteRuntime {
  const activeDoc = getActiveReaderDocument();
  if (runtime && runtime.dialog.isConnected && runtime.dialog.ownerDocument === activeDoc) {
    return runtime;
  }
  const existing = activeById(COMMAND_PALETTE_ID);
  existing?.remove();

  const host = activeById(ids.readingView) || activeDoc.body;
  const hostDoc = resolveNodeDocument(host);
  const dialog = hostDoc.createElement("dialog");
  dialog.id = COMMAND_PALETTE_ID;
  dialog.className = "biliscript-cmd-palette";
  dialog.setAttribute("closedby", "any");
  dialog.setAttribute("aria-label", "命令面板");

  const listId = `${COMMAND_PALETTE_ID}-list`;
  dialog.innerHTML = `
    <div class="biliscript-cmd-surface">
      <div class="biliscript-cmd-header">
        <input
          type="text"
          class="biliscript-cmd-input"
          placeholder="搜索动作、切换思考强度、输入时间戳或字幕关键词…"
          aria-label="搜索命令或字幕"
          role="combobox"
          aria-expanded="true"
          aria-controls="${listId}"
          aria-autocomplete="list"
          autocomplete="off"
          spellcheck="false"
        />
        <button type="button" class="biliscript-cmd-close" aria-label="关闭命令面板" title="关闭（Esc）">
          ${renderUiIcon("close", { size: 16 })}
        </button>
      </div>
      <div class="biliscript-cmd-status" role="status" aria-live="polite" hidden></div>
      <div id="${listId}" class="biliscript-cmd-list" role="listbox" aria-label="可用命令"></div>
      <footer class="biliscript-cmd-footer">
        <span class="biliscript-cmd-foot-hint"><kbd class="biliscript-cmd-kbd">↑</kbd><kbd class="biliscript-cmd-kbd">↓</kbd> 选择</span>
        <span class="biliscript-cmd-foot-hint"><kbd class="biliscript-cmd-kbd">↵</kbd> 执行</span>
        <span class="biliscript-cmd-foot-hint"><kbd class="biliscript-cmd-kbd">Esc</kbd> 关闭</span>
      </footer>
    </div>
  `;

  host.appendChild(dialog);

  const input = dialog.querySelector<HTMLInputElement>(".biliscript-cmd-input");
  const list = dialog.querySelector<HTMLElement>(".biliscript-cmd-list");
  const statusEl = dialog.querySelector<HTMLElement>(".biliscript-cmd-status");
  const closeBtn = dialog.querySelector<HTMLButtonElement>(".biliscript-cmd-close");
  if (!input || !list || !statusEl || !closeBtn) {
    throw new Error("Command palette DOM template is incomplete");
  }

  const rt: PaletteRuntime = {
    dialog,
    input,
    list,
    statusEl,
    items: [],
    buttons: [],
    activeIndex: 0,
    executing: false,
    execGen: 0,
    statusTimer: null,
    returnFocusEl: null
  };

  const isOutsideDialog = (event: PointerEvent): boolean => {
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  };
  let pressedOutside = false;
  dialog.addEventListener("pointerdown", (event) => {
    pressedOutside = isOutsideDialog(event);
  });
  dialog.addEventListener("pointerup", (event) => {
    if (pressedOutside && isOutsideDialog(event)) {
      closeCommandPalette();
    }
    pressedOutside = false;
  });

  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeCommandPalette({ restoreFocus: true });
  });

  dialog.addEventListener("close", () => {
    if (rt.statusTimer !== null) {
      clearTimeout(rt.statusTimer);
      rt.statusTimer = null;
    }
    rt.executing = false;
    rt.execGen += 1;
    dialog.returnValue = "";
  });

  closeBtn.addEventListener("click", () => {
    closeCommandPalette();
  });

  input.addEventListener("input", () => {
    showPaletteStatus(rt, "");
    rt.items = resolveCommandPaletteItems(input.value);
    rt.activeIndex = rt.items.length > 0 ? 0 : -1;
    renderList(rt);
  });

  input.addEventListener("keydown", (event) => {
    if (event.isComposing) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex(rt, rt.activeIndex + 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex(rt, rt.activeIndex - 1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      setActiveIndex(rt, 0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      setActiveIndex(rt, rt.items.length - 1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (rt.activeIndex >= 0) {
        void executeActiveItem(rt, rt.activeIndex);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeCommandPalette();
    }
  });

  list.addEventListener("mousemove", (event) => {
    if (!isElementNode(event.target)) {
      return;
    }
    const btn = event.target.closest<HTMLButtonElement>(".biliscript-cmd-item");
    if (!btn) {
      return;
    }
    const idx = Number(btn.dataset.cmdIndex);
    if (Number.isInteger(idx) && idx !== rt.activeIndex) {
      setActiveIndex(rt, idx, "pointer");
    }
  });

  list.addEventListener("click", (event) => {
    if (!isElementNode(event.target)) {
      return;
    }
    const btn = event.target.closest<HTMLButtonElement>(".biliscript-cmd-item");
    if (!btn) {
      return;
    }
    const idx = Number(btn.dataset.cmdIndex);
    if (Number.isInteger(idx) && idx >= 0) {
      void executeActiveItem(rt, idx);
    }
  });

  runtime = rt;
  return rt;
}

export function isCommandPaletteOpen(): boolean {
  return isDialogOpen(runtime?.dialog);
}

let fallbackEscDoc: Document | null = null;
let stopPaletteHostWatch: (() => void) | null = null;

function unbindFallbackEsc(): void {
  if (!fallbackEscBound) {
    return;
  }
  safeRemoveListener(fallbackEscDoc, "keydown", onFallbackEscKeyDown, true);
  fallbackEscDoc = null;
  fallbackEscBound = false;
}

function ensurePaletteHostWatch(): void {
  if (stopPaletteHostWatch) {
    return;
  }
  stopPaletteHostWatch = onActiveHostChange((ctx) => {
    closeCommandPalette();
    if (!runtime) {
      return;
    }
    let keepRuntime = false;
    try {
      const readingView = activeById(ids.readingView);
      keepRuntime =
        runtime.dialog.isConnected &&
        runtime.dialog.ownerDocument === ctx.doc &&
        Boolean(readingView && readingView.contains(runtime.dialog));
    } catch {
      keepRuntime = false;
    }
    if (!keepRuntime) {
      try {
        runtime.dialog.remove();
      } catch {
      }
      runtime = null;
    }
  });
}

let paletteGeneration = 0;

async function loadThinkingCommands(rt: PaletteRuntime, generation: number): Promise<void> {
  const chat = await ensureReaderChatTab();
  const controls = await chat.getChatThinkingControls();
  if (generation !== paletteGeneration || runtime !== rt || !isDialogOpen(rt.dialog)) return;
  rt.thinking = controls;
  const active = rt.items[rt.activeIndex]?.id;
  rt.items = resolveCommandPaletteItems(rt.input.value);
  rt.activeIndex = rt.items.length ? Math.max(0, rt.items.findIndex(item => item.id === active)) : -1;
  renderList(rt);
}

export function openCommandPalette(): void {
  if (!isReaderViewOpen()) {
    return;
  }
  const rt = ensurePaletteDom();
  ensurePaletteHostWatch();
  if (rt.statusTimer !== null) {
    clearTimeout(rt.statusTimer);
    rt.statusTimer = null;
  }
  rt.executing = false;
  rt.execGen += 1;
  showPaletteStatus(rt, "");
  rt.input.value = "";
  delete rt.thinking;
  const openGen = ++paletteGeneration;
  void loadThinkingCommands(rt, openGen).catch(() => {});
  void sendRuntimeMessage({ type: "get-browser-commands" })
    .then((res) => {
      if (!res?.ok || !Array.isArray(res.commands)) return;
      setCachedBrowserCommands(res.commands);
      if (openGen !== paletteGeneration || !isDialogOpen(rt.dialog)) return;
      const active = rt.items[rt.activeIndex]?.id;
      rt.items = resolveCommandPaletteItems(rt.input.value);
      rt.activeIndex = rt.items.length ? Math.max(0, rt.items.findIndex((item) => item.id === active)) : -1;
      renderList(rt);
    })
    .catch(() => {});
  rt.items = resolveCommandPaletteItems("");
  rt.activeIndex = rt.items.length > 0 ? 0 : -1;
  renderList(rt);

  const wasOpen = isDialogOpen(rt.dialog) && rt.dialog.getAttribute("data-biliscript-closing") !== "1";
  cancelTriggerExit(rt.dialog);
  if (!wasOpen) {
    const active = resolveNodeDocument(rt.dialog).activeElement;
    rt.returnFocusEl =
      isElementNode(active) && !rt.dialog.contains(active) ? (active as HTMLElement) : null;
  }
  if (!isDialogOpen(rt.dialog)) {
    if (isNativeModalDialog(rt.dialog)) {
      rt.dialog.showModal();
    } else {
      rt.dialog.setAttribute("open", "");
      if (!fallbackEscBound) {
        fallbackEscDoc = resolveNodeDocument(rt.dialog);
        fallbackEscDoc.addEventListener("keydown", onFallbackEscKeyDown, true);
        fallbackEscBound = true;
      }
    }
  }
  if (!wasOpen) {
    animateTriggerEnter({
      target: rt.dialog,
      trigger: null,
      fallbackOrigin: "top center",
      fromScale: 0.97,
      durationMs: 160
    });
  }
  rt.input.focus({ preventScroll: true });
}

export function closeCommandPalette(options: { restoreFocus?: boolean; immediate?: boolean } = {}): void {
  if (!runtime) {
    return;
  }
  const rt = runtime;
  const { restoreFocus = true, immediate = false } = options;
  if (rt.statusTimer !== null) {
    clearTimeout(rt.statusTimer);
    rt.statusTimer = null;
  }
  rt.executing = false;
  rt.execGen += 1;
  unbindFallbackEsc();
  const targetFocus = rt.returnFocusEl;
  rt.returnFocusEl = null;
  const finish = () => {
    try {
      if (isDialogOpen(rt.dialog)) {
        if (typeof rt.dialog.close === "function") {
          rt.dialog.close();
        } else {
          rt.dialog.removeAttribute("open");
        }
      }
    } catch {
      try {
        rt.dialog.removeAttribute("open");
      } catch {
      }
    }
    try {
      if (restoreFocus && !isDialogOpen(rt.dialog) && targetFocus?.isConnected) {
        targetFocus.focus({ preventScroll: true });
      }
    } catch {
    }
  };
  if (immediate || !isDialogOpen(rt.dialog)) {
    cancelTriggerExit(rt.dialog);
    finish();
    return;
  }
  animateTriggerExit({
    target: rt.dialog,
    host: rt.dialog,
    trigger: null,
    fallbackOrigin: "top center",
    toScale: 0.97,
    durationMs: 110,
    onFinish: finish
  });
}

export function toggleCommandPalette(): void {
  if (isCommandPaletteOpen()) {
    closeCommandPalette({ restoreFocus: true });
  } else {
    openCommandPalette();
  }
}

export function disposeCommandPalette(): void {
  closeCommandPalette({ restoreFocus: false, immediate: true });
  stopPaletteHostWatch?.();
  stopPaletteHostWatch = null;
  if (runtime) {
    try {
      runtime.dialog.remove();
    } catch {
    }
    runtime = null;
  }
}
