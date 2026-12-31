import { isCollectionBvid } from "../shared/collection-actions.js";

function cardBvid(card: Element): string | undefined {
  const link = card.querySelector<HTMLAnchorElement>('a[href*="/video/BV"]');
  if (!link || link.origin !== "https://www.bilibili.com") return;
  const raw = /^\/video\/([^/]+)\/?$/.exec(link.pathname)?.[1];
  return isCollectionBvid(raw) ? raw : undefined;
}

export function createFavoriteSelection() {
  const selected = new Set<string>();

  return (root: Element, count: Element): string[] | null => {
    const total = Number(count.textContent.match(/\d+/)?.[0]);
    if (!Number.isSafeInteger(total)) return null;
    if (!total) {
      selected.clear();
      return [];
    }

    const visible = new Set<string>();
    const checked = new Set<string>();
    for (const card of root.querySelectorAll(".items__item")) {
      const box = card.querySelector(".bili-card-checkbox--visible");
      if (!box) return null;
      const bvid = cardBvid(card);
      const marked = box.classList.contains("bili-card-checkbox--checked");
      if (!bvid) {
        if (marked) return null;
        continue;
      }
      visible.add(bvid);
      if (marked) checked.add(bvid);
    }

    if (!visible.size || checked.size > total) return null;
    if (checked.size === total) {
      selected.clear();
    } else {
      for (const bvid of visible) {
        if (!checked.has(bvid)) selected.delete(bvid);
      }
    }
    for (const bvid of checked) selected.add(bvid);
    return selected.size === total ? Array.from(selected) : null;
  };
}
