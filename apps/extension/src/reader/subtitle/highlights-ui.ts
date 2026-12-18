import { state } from "@biliscript/reader/state/page-state";
import { activeById, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import type { VideoKey } from "@biliscript/core/shared/brand";
import { isHtmlElement, resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import { logWarn } from "@biliscript/core/shared/logging";
import {
  animateFlipEnter,
  animateFlipExit,
  cancelFlipAnimations,
  cancelFlipExitGhosts,
  captureFlipSnapshot
} from "@biliscript/reader/ui/flip-motion";
import {
  addVideoHighlight,
  loadVideoHighlights,
  removeSubtitleIndexHighlights,
  resolveHighlightVideoKey,
  restoreVideoHighlights,
  type AddNoteHighlightInput,
  type NoteHighlightItem
} from "../../notes/highlights-store.js";
import { findSubtitleItem, SUBTITLE_ITEM_CLASS } from "@biliscript/reader/views/subtitle-item-dom";
import { showSubtitleNotice } from "./notice.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import {
  invalidateReaderUndoAction,
  pushReaderUndoAction
} from "../undo-controller.js";

export const SUBTITLE_HIGHLIGHT_CLASS = "is-note-highlighted";
export const SUBTITLE_HIGHLIGHT_BADGE_CLASS = "biliscript-reading-note-badge";
const FLIP_NEIGHBOR_LIMIT = 30;
const MAX_ANIMATED_HIGHLIGHT_BATCH = 6;

interface PendingSubtitleHighlightOp {
  id: number;
  videoKey: VideoKey;
  subtitleIndex: number;
  action: "add" | "remove";
}

let cachedVideoKey: VideoKey | "" = "";
let confirmedSubtitleIndexes = new Set<number>();
let cachedSubtitleIndexes = new Set<number>();
let pendingHighlightOps: PendingSubtitleHighlightOp[] = [];
let nextOptimisticOpId = 1;
const highlightTargetVersions = new Map<string, number>();
const trackedHighlightLists = new Set<HTMLElement>();
let stopHostMotionCleanup: (() => void) | null = null;

function highlightVersionKey(videoKey: VideoKey, subtitleIndex: number): string {
  return `${videoKey}:${subtitleIndex}`;
}

function getHighlightTargetVersion(videoKey: VideoKey, subtitleIndex: number): number {
  return highlightTargetVersions.get(highlightVersionKey(videoKey, subtitleIndex)) ?? 0;
}

function bumpHighlightTargetVersion(videoKey: VideoKey, subtitleIndex: number): number {
  const key = highlightVersionKey(videoKey, subtitleIndex);
  const next = (highlightTargetVersions.get(key) ?? 0) + 1;
  highlightTargetVersions.set(key, next);
  return next;
}

function cancelHighlightListMotion(listEl: HTMLElement | null | undefined): void {
  if (!listEl) {
    return;
  }
  cancelFlipExitGhosts(listEl);
  cancelFlipAnimations(
    listEl.querySelectorAll(`.${SUBTITLE_ITEM_CLASS}, .${SUBTITLE_HIGHLIGHT_BADGE_CLASS}`)
  );
}

function cancelAllTrackedHighlightMotion(): void {
  const currentListEl = activeById(ids.readingSubtitleList);
  for (const listEl of trackedHighlightLists) {
    cancelHighlightListMotion(listEl);
  }
  trackedHighlightLists.clear();
  if (currentListEl) {
    cancelHighlightListMotion(currentListEl);
  }
  stopHostMotionCleanup?.();
  stopHostMotionCleanup = null;
}

function trackHighlightListForHostCleanup(listEl: HTMLElement | null | undefined): void {
  if (!listEl) {
    return;
  }
  trackedHighlightLists.add(listEl);
  if (!stopHostMotionCleanup) {
    stopHostMotionCleanup = onActiveHostChange(() => {
      cancelAllTrackedHighlightMotion();
    });
  }
}

export function currentHighlightVideoKey(): VideoKey | "" {
  const url = state.clip.currentUrl || (typeof location !== "undefined" ? location.href : "");
  return resolveHighlightVideoKey(state.clip.bvid, url, state.clip.site);
}

function collectHighlightedSubtitleIndexes(items: readonly NoteHighlightItem[]): Set<number> {
  const set = new Set<number>();
  for (const item of items) {
    if (item.source === "subtitle" && typeof item.subtitleIndex === "number" && item.subtitleIndex >= 0) {
      set.add(item.subtitleIndex);
    }
  }
  return set;
}

function collectFollowingSubtitleSiblings(itemEl: HTMLElement): HTMLElement[] {
  const siblings: HTMLElement[] = [];
  let cursor = itemEl.nextElementSibling;
  while (cursor && siblings.length < FLIP_NEIGHBOR_LIMIT) {
    if (isHtmlElement(cursor) && cursor.classList.contains(SUBTITLE_ITEM_CLASS)) {
      siblings.push(cursor);
    }
    cursor = cursor.nextElementSibling;
  }
  return siblings;
}

function ensureNoteBadge(
  itemEl: HTMLElement,
  highlighted: boolean,
  options?: { animate?: boolean; listEl?: HTMLElement | null }
): boolean {
  itemEl.classList.toggle(SUBTITLE_HIGHLIGHT_CLASS, highlighted);
  const existing = itemEl.querySelector<HTMLElement>(`.${SUBTITLE_HIGHLIGHT_BADGE_CLASS}`);
  if (!highlighted) {
    if (!existing) {
      return false;
    }
    if (options?.animate) {
      const scope = options.listEl ?? itemEl.parentElement;
      const host = scope?.parentElement ?? scope;
      animateFlipExit(existing, {
        host,
        scope,
        guardTarget: itemEl,
        durationMs: 160,
        scaleTo: 0.9
      });
    }
    existing.remove();
    return true;
  }
  if (existing) {
    return false;
  }
  const badge = resolveNodeDocument(itemEl).createElement("span");
  badge.className = SUBTITLE_HIGHLIGHT_BADGE_CLASS;
  badge.setAttribute("role", "button");
  badge.setAttribute("tabindex", "0");
  badge.dataset.subtitleAction = "remove-highlight";
  badge.title = "已存笔记（点击取消高亮）";
  badge.setAttribute("aria-label", "取消该句笔记高亮");
  badge.textContent = "笔记";
  itemEl.appendChild(badge);
  if (options?.animate) {
    animateFlipEnter(badge, {
      spring: "crisp",
      durationMs: 180,
      offsetY: 0,
      scaleFrom: 0.88
    });
  }
  return true;
}

export function applySubtitleHighlightsToList(
  listEl: HTMLElement | null = activeById(ids.readingSubtitleList),
  indexes: ReadonlySet<number> = cachedSubtitleIndexes,
  options?: { animate?: boolean }
): void {
  if (!listEl) {
    return;
  }
  const items = listEl.querySelectorAll<HTMLElement>(`.${SUBTITLE_ITEM_CLASS}`);
  if (!options?.animate) {
    items.forEach((itemEl) => {
      const idx = Number(itemEl.dataset.index);
      const highlighted = Number.isInteger(idx) && indexes.has(idx);
      ensureNoteBadge(itemEl, highlighted);
    });
    return;
  }
  const changes: Array<{ itemEl: HTMLElement; highlighted: boolean }> = [];
  items.forEach((itemEl) => {
    const idx = Number(itemEl.dataset.index);
    const highlighted = Number.isInteger(idx) && indexes.has(idx);
    const hasBadge = itemEl.querySelector(`.${SUBTITLE_HIGHLIGHT_BADGE_CLASS}`) !== null;
    if (highlighted !== hasBadge) {
      changes.push({ itemEl, highlighted });
    } else {
      itemEl.classList.toggle(SUBTITLE_HIGHLIGHT_CLASS, highlighted);
    }
  });
  if (changes.length === 0) {
    return;
  }
  if (changes.length > MAX_ANIMATED_HIGHLIGHT_BATCH) {
    for (const change of changes) {
      ensureNoteBadge(change.itemEl, change.highlighted);
    }
    return;
  }
  const affectedSiblings = new Set<HTMLElement>();
  for (const change of changes) {
    for (const sibling of collectFollowingSubtitleSiblings(change.itemEl)) {
      affectedSiblings.add(sibling);
    }
  }
  trackHighlightListForHostCleanup(listEl);
  const snapshot = captureFlipSnapshot(affectedSiblings);
  for (const change of changes) {
    ensureNoteBadge(change.itemEl, change.highlighted, { animate: true, listEl });
  }
  snapshot.play({ spring: "crisp", axis: "y" });
}

export function applySubtitleHighlightsToRange(
  listEl: HTMLElement | null,
  fromIndex: number,
  toIndex: number
): void {
  if (!listEl || cachedSubtitleIndexes.size === 0) {
    return;
  }
  for (let idx = fromIndex; idx < toIndex; idx += 1) {
    if (!cachedSubtitleIndexes.has(idx)) {
      continue;
    }
    const itemEl = findSubtitleItem(listEl, idx);
    if (itemEl) {
      ensureNoteBadge(itemEl, true);
    }
  }
}

function computeEffectiveSubtitleIndexes(videoKey: VideoKey | ""): Set<number> {
  const effective = new Set(confirmedSubtitleIndexes);
  if (!videoKey) {
    return effective;
  }
  for (const op of pendingHighlightOps) {
    if (op.videoKey !== videoKey) {
      continue;
    }
    if (op.action === "add") {
      effective.add(op.subtitleIndex);
    } else {
      effective.delete(op.subtitleIndex);
    }
  }
  return effective;
}

function syncSingleSubtitleItemDom(itemIndex: number): void {
  const listEl = activeById(ids.readingSubtitleList);
  if (!listEl) {
    return;
  }
  const itemEl = findSubtitleItem(listEl, itemIndex);
  if (!itemEl) {
    return;
  }
  trackHighlightListForHostCleanup(listEl);
  const siblings = collectFollowingSubtitleSiblings(itemEl);
  const snapshot = captureFlipSnapshot(siblings);
  const changed = ensureNoteBadge(itemEl, cachedSubtitleIndexes.has(itemIndex), {
    animate: true,
    listEl
  });
  if (changed) {
    snapshot.play({ spring: "crisp", axis: "y" });
  }
}

function beginOptimisticSubtitleHighlightOp(
  videoKey: VideoKey,
  subtitleIndex: number,
  action: "add" | "remove"
): number {
  if (cachedVideoKey !== videoKey) {
    cachedVideoKey = videoKey;
    confirmedSubtitleIndexes = new Set();
  }
  const opId = nextOptimisticOpId++;
  pendingHighlightOps.push({ id: opId, videoKey, subtitleIndex, action });
  cachedSubtitleIndexes = computeEffectiveSubtitleIndexes(videoKey);
  syncSingleSubtitleItemDom(subtitleIndex);
  return opId;
}

function removePendingOp(opId: number): void {
  const idx = pendingHighlightOps.findIndex((op) => op.id === opId);
  if (idx >= 0) {
    pendingHighlightOps.splice(idx, 1);
  }
}

function commitOptimisticSubtitleHighlightOp(
  opId: number,
  videoKey: VideoKey,
  items: readonly NoteHighlightItem[]
): void {
  removePendingOp(opId);
  if (videoKey !== currentHighlightVideoKey()) {
    return;
  }
  syncSubtitleHighlightsCache(videoKey, items);
}

function rollbackOptimisticSubtitleHighlightOp(
  opId: number,
  videoKey: VideoKey,
  subtitleIndex: number
): void {
  removePendingOp(opId);
  if (videoKey !== currentHighlightVideoKey()) {
    return;
  }
  if (cachedVideoKey !== videoKey) {
    return;
  }
  cachedSubtitleIndexes = computeEffectiveSubtitleIndexes(videoKey);
  syncSingleSubtitleItemDom(subtitleIndex);
}

export function syncSubtitleHighlightsCache(videoKey: VideoKey | "", items: readonly NoteHighlightItem[]): void {
  const sameVideo = Boolean(videoKey) && cachedVideoKey === videoKey;
  const listEl = activeById(ids.readingSubtitleList);
  if (!sameVideo && listEl) {
    cancelHighlightListMotion(listEl);
  }
  cachedVideoKey = videoKey;
  confirmedSubtitleIndexes = collectHighlightedSubtitleIndexes(items);
  if (videoKey && confirmedSubtitleIndexes.size > 0) {
    invalidateReaderUndoAction((action) => {
      if (action.kind !== "subtitle-highlight" || action.videoKey !== videoKey || !action.targetKey) {
        return false;
      }
      const idx = Number(action.targetKey);
      return Number.isInteger(idx) && confirmedSubtitleIndexes.has(idx);
    });
  }
  cachedSubtitleIndexes = computeEffectiveSubtitleIndexes(videoKey);
  applySubtitleHighlightsToList(listEl, cachedSubtitleIndexes, { animate: sameVideo });
}

export async function refreshSubtitleHighlightsFromStore(): Promise<void> {
  const videoKey = currentHighlightVideoKey();
  if (!videoKey) {
    cachedVideoKey = "";
    confirmedSubtitleIndexes = new Set();
    cachedSubtitleIndexes = new Set();
    applySubtitleHighlightsToList();
    return;
  }
  let items: NoteHighlightItem[];
  try {
    items = await loadVideoHighlights(videoKey);
  } catch {
    return;
  }
  if (videoKey !== currentHighlightVideoKey()) {
    return;
  }
  syncSubtitleHighlightsCache(videoKey, items);
}

export async function addSubtitleItemHighlight(
  input: AddNoteHighlightInput
): Promise<{ item: NoteHighlightItem | null; added: boolean; items: NoteHighlightItem[] } | null> {
  const videoKey = currentHighlightVideoKey();
  const text = String(input.text || "").trim();
  if (!videoKey || !text) {
    return null;
  }
  const subtitleIndex =
    input.source === "subtitle" &&
    input.subtitleIndex !== undefined &&
    Number.isInteger(input.subtitleIndex) &&
    input.subtitleIndex >= 0
      ? input.subtitleIndex
      : undefined;
  if (subtitleIndex !== undefined) {
    bumpHighlightTargetVersion(videoKey, subtitleIndex);
    invalidateReaderUndoAction({
      kind: "subtitle-highlight",
      videoKey,
      targetKey: String(subtitleIndex)
    });
  }
  const opId =
    subtitleIndex !== undefined
      ? beginOptimisticSubtitleHighlightOp(videoKey, subtitleIndex, "add")
      : null;
  try {
    const res = await addVideoHighlight(videoKey, {
      ...input,
      text,
      ...(subtitleIndex !== undefined ? { subtitleIndex } : {})
    });
    if (opId !== null) {
      commitOptimisticSubtitleHighlightOp(opId, videoKey, res.items);
    } else if (videoKey === currentHighlightVideoKey()) {
      syncSubtitleHighlightsCache(videoKey, res.items);
    }
    return res;
  } catch (error) {
    if (opId !== null && subtitleIndex !== undefined) {
      rollbackOptimisticSubtitleHighlightOp(opId, videoKey, subtitleIndex);
    }
    if (videoKey === currentHighlightVideoKey()) {
      showSubtitleNotice(
        subtitleIndex !== undefined
          ? "保存笔记高亮失败，已恢复原状态，请重试。"
          : "保存笔记高亮失败，请重试。"
      );
    }
    logWarn("[BILISCRIPT] add subtitle highlight failed", error);
    return null;
  }
}

export async function removeSubtitleItemHighlight(itemIndex: number): Promise<boolean> {
  const videoKey = currentHighlightVideoKey();
  if (!videoKey || !Number.isInteger(itemIndex) || itemIndex < 0) {
    return false;
  }
  const versionAtStart = getHighlightTargetVersion(videoKey, itemIndex);
  const opId = beginOptimisticSubtitleHighlightOp(videoKey, itemIndex, "remove");
  try {
    const result = await removeSubtitleIndexHighlights(videoKey, itemIndex);
    commitOptimisticSubtitleHighlightOp(opId, videoKey, result.items);
    if (
      result.removedCount > 0 &&
      result.removedItems.length > 0 &&
      getHighlightTargetVersion(videoKey, itemIndex) === versionAtStart
    ) {
      const snapshotEntries = result.removedItems.map((entry) => ({
        index: entry.index,
        item: { ...entry.item }
      }));
      pushReaderUndoAction({
        label: "已取消笔记高亮",
        kind: "subtitle-highlight",
        videoKey,
        targetKey: String(itemIndex),
        onUndo: async () => {
          const restored = await restoreVideoHighlights(videoKey, snapshotEntries);
          if (videoKey === currentHighlightVideoKey()) {
            syncSubtitleHighlightsCache(videoKey, restored.items);
          }
        }
      });
    }
    return result.removedCount > 0;
  } catch (error) {
    rollbackOptimisticSubtitleHighlightOp(opId, videoKey, itemIndex);
    if (videoKey === currentHighlightVideoKey()) {
      showSubtitleNotice("取消笔记高亮失败，已恢复原状态，请重试。");
    }
    logWarn("[BILISCRIPT] remove subtitle highlight failed", error);
    return false;
  }
}

export function getCachedHighlightVideoKey(): VideoKey | "" {
  return cachedVideoKey;
}

export function getCachedHighlightedSubtitleIndexes(): ReadonlySet<number> {
  return new Set(cachedSubtitleIndexes);
}

export function resetSubtitleHighlightsUiForTests(): void {
  cancelAllTrackedHighlightMotion();
  cachedVideoKey = "";
  confirmedSubtitleIndexes = new Set();
  cachedSubtitleIndexes = new Set();
  pendingHighlightOps = [];
  nextOptimisticOpId = 1;
  highlightTargetVersions.clear();
}
