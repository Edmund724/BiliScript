export function formatNoteDraftCharCountText(charCount: number): string {
  const count = Math.max(0, Math.floor(charCount));
  return count > 0 ? `${count} 字` : "空";
}

export interface NoteDraftHeaderElements {
  triggerBtn: HTMLButtonElement | null;
  triggerBadge: HTMLElement | null;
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
    els.triggerBtn.classList.toggle("has-draft", hasDraft);
    const label = hasDraft ? `笔记草稿（${count} 字）` : "笔记草稿";
    els.triggerBtn.title = label;
    els.triggerBtn.setAttribute("aria-label", label);
  }
  return hasDraft;
}
