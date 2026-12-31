import { state } from "@biliscript/reader/state/page-state";
import { rememberAutoOpenSuppression, type CollectSeriesKeys } from "./auto-open-suppression.js";

const BILI_BVID_RE = /^BV[0-9A-Za-z]+$/;
const BILI_HREF_BVID_RE = /\/video\/(BV[0-9A-Za-z]+)/;
const POS_INT_RE = /^[1-9]\d*$/;

const collectSeriesKeys: CollectSeriesKeys = (keys, target) => {
  if (typeof document === "undefined") return;
  if (target.kind === "ugc") {
    const canonicalUgc = target.bvid;
    if (!BILI_BVID_RE.test(canonicalUgc)) return;
    for (const container of document.querySelectorAll(
      ".video-pod, .base-video-sections-v1, .video-sections-v1, .pod-list"
    )) {
      const found = new Set<string>();
      container.querySelectorAll('[data-key^="BV"]').forEach((el) => {
        const k = (el.getAttribute("data-key") || "").trim();
        if (BILI_BVID_RE.test(k)) found.add(k);
      });
      container.querySelectorAll('a[href*="/video/BV"]').forEach((a) => {
        const m = (a.getAttribute("href") || "").match(BILI_HREF_BVID_RE);
        if (m?.[1]) found.add(m[1]);
      });
      if (found.has(canonicalUgc) && found.size >= 2) {
        found.forEach((bv) => keys.add(`u:${bv}`));
      }
    }
    return;
  }
  const epRe = new RegExp(`/${target.kind}/play/ep([1-9]\\d*)`, "i");
  const found = new Set<string>();
  document.querySelectorAll(`a[href*="/${target.kind}/play/ep"]`).forEach((a) => {
    const id = (a.getAttribute("href") || "").match(epRe)?.[1];
    if (id) found.add(id);
  });
  document.querySelectorAll("[data-ep-id]").forEach((el) => {
    const id = (el.getAttribute("data-ep-id") || "").trim();
    if (POS_INT_RE.test(id)) found.add(id);
  });
  if (found.size >= 2 && (target.targetType !== "ep" || found.has(target.id))) {
    found.forEach((id) => keys.add(`${target.kind}:ep:${id}`));
  }
};

export function rememberClosedCollection(url: string): void {
  rememberAutoOpenSuppression(url, state.clip, collectSeriesKeys);
}
