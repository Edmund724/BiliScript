export const CHAT_MORE_LABEL_EMPTY_DRAFT = "新会话、历史与笔记草稿";
export const CHAT_MORE_LABEL_WITH_DRAFT = "新会话、历史与排版";

export function formatNoteDraftCharCountText(charCount: number): string {
  const count = Math.max(0, Math.floor(charCount));
  return count > 0 ? `${count} 字` : "空";
}

export interface NoteDraftHeaderElements {
  triggerBtn: HTMLButtonElement | null;
  triggerBadge: HTMLElement | null;
  moreBtn?: HTMLButtonElement | null | undefined;
  moreNoteDraftBtn?: HTMLButtonElement | null | undefined;
}

export function syncNoteDraftHeaderUi(
  els: NoteDraftHeaderElements,
  charCount: number
): boolean {
  const count = Math.max(0, Math.floor(charCount));
  const hasDraft = count > 0;
  if (els.triggerBadge) {
    els.triggerBadge.textContent = "";
    els.triggerBadge.hidden = !hasDraft;
  }
  if (els.triggerBtn) {
    els.triggerBtn.hidden = !hasDraft;
    els.triggerBtn.classList.toggle("has-draft", hasDraft);
    const label = hasDraft ? `笔记草稿（${count} 字）` : "笔记草稿";
    els.triggerBtn.title = label;
    els.triggerBtn.setAttribute("aria-label", label);
  }
  if (els.moreNoteDraftBtn) {
    els.moreNoteDraftBtn.hidden = hasDraft;
  }
  if (els.moreBtn) {
    const moreLabel = hasDraft ? CHAT_MORE_LABEL_WITH_DRAFT : CHAT_MORE_LABEL_EMPTY_DRAFT;
    els.moreBtn.title = moreLabel;
    els.moreBtn.setAttribute("aria-label", moreLabel);
  }
  return hasDraft;
}
