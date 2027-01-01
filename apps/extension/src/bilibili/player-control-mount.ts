import {
  BILI_HOST_SELECTORS,
  biliHostAdapter,
  querySelectorFallback,
  type HostObserverHandle
} from "./host-adapter.js";
import { contentEventBus } from "../shared/content-event-bus.js";

const LIVE_ROOM_EXT_NODES_SELECTOR = BILI_HOST_SELECTORS.liveRoomExtNodes;
const QUALITY_LABEL_PATTERN = /清晰度|4K|1080P|720P|480P|360P|超清|高清|高码率/i;
const NATIVE_CONTROL_BAR_BUTTON_SELECTOR = [
  ".bpx-player-ctrl-playbackrate",
  BILI_HOST_SELECTORS.playerVolumeControl,
  BILI_HOST_SELECTORS.playerQualityControl,
  ".bpx-player-ctrl-btn:not([data-biliscript-extension-node])"
].join(", ");

export function isControlBarElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected || el.hidden) {
    return false;
  }
  if (el.classList.contains("bpx-state-disabled")) {
    return false;
  }
  if (el.style.display === "none" || el.style.visibility === "hidden") {
    return false;
  }
  if (el.getAttribute("data-control-collapsed") === "true") {
    return false;
  }
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const computed = window.getComputedStyle(el);
    if (
      computed.display === "none" ||
      computed.visibility === "hidden" ||
      computed.opacity === "0"
    ) {
      return false;
    }
  }
  return true;
}

export function isControlBarReady(
  controlBar: HTMLElement,
  options: { excludeSubtitle?: boolean } = {}
): boolean {
  if (!isControlBarElementVisible(controlBar)) {
    return false;
  }
  const anchors = controlBar.querySelectorAll<HTMLElement>(NATIVE_CONTROL_BAR_BUTTON_SELECTOR);
  for (const anchor of anchors) {
    if (anchor.closest("[data-biliscript-extension-node]")) {
      continue;
    }
    if (options.excludeSubtitle && anchor.classList.contains("bpx-player-ctrl-subtitle")) {
      continue;
    }
    if (isControlBarElementVisible(anchor)) {
      return true;
    }
  }
  return false;
}

export type ControlBarPlacement =
  | { kind: "before"; parent: HTMLElement; reference: Element }
  | { kind: "prepend"; parent: HTMLElement }
  | { kind: "append"; parent: HTMLElement };

export interface ResolveControlBarPlacementOptions {
  host?: ParentNode | null;
  preferLiveRoomExtNodes?: boolean;
  fallbackToHost?: boolean;
  allowDocumentFallback?: boolean;
}

export function findControlBottomRightNode(
  host?: ParentNode | null,
  allowDocumentFallback = true
): HTMLElement | null {
  const fromHost = querySelectorFallback<HTMLElement>(
    BILI_HOST_SELECTORS.playerControlContainers,
    host ?? null
  );
  if (fromHost) {
    return fromHost;
  }
  if (!allowDocumentFallback) {
    return null;
  }
  return querySelectorFallback<HTMLElement>(BILI_HOST_SELECTORS.playerControlContainers, document);
}

export function findQualityControlNode(
  host?: ParentNode | null,
  allowDocumentFallback = true
): Element | null {
  const controlRoots = [
    host?.querySelector(BILI_HOST_SELECTORS.playerControlBottomRight) ?? null,
    host?.querySelector(BILI_HOST_SELECTORS.playerControlWrap) ?? null,
    ...(allowDocumentFallback
      ? [
          document.querySelector(BILI_HOST_SELECTORS.playerControlBottomRight),
          document.querySelector(BILI_HOST_SELECTORS.playerControlWrap)
        ]
      : [])
  ].filter((node): node is Element => Boolean(node));

  for (const root of controlRoots) {
    const direct = root.querySelector(BILI_HOST_SELECTORS.playerQualityControl);
    if (direct) {
      return direct;
    }
    const candidates = Array.from(root.querySelectorAll(".bpx-player-ctrl-btn, button, [role='button']"));
    for (const child of candidates) {
      const text = [
        child.getAttribute("aria-label"),
        child.getAttribute("title"),
        child.getAttribute("data-text"),
        child.textContent,
        typeof child.className === "string" ? child.className : ""
      ].join(" ");
      if (QUALITY_LABEL_PATTERN.test(text)) {
        return child;
      }
    }
  }
  return null;
}

export function resolveControlBarPlacement(
  options: ResolveControlBarPlacementOptions = {}
): ControlBarPlacement | null {
  const {
    host = null,
    preferLiveRoomExtNodes = false,
    fallbackToHost = false,
    allowDocumentFallback = true
  } = options;

  if (preferLiveRoomExtNodes && host) {
    const modernControls = host.querySelector<HTMLElement>(LIVE_ROOM_EXT_NODES_SELECTOR);
    if (modernControls) {
      return { kind: "prepend", parent: modernControls };
    }
  }

  const qualityNode = findQualityControlNode(host, allowDocumentFallback);
  if (
    qualityNode instanceof HTMLElement &&
    qualityNode.parentElement instanceof HTMLElement &&
    isControlBarElementVisible(qualityNode)
  ) {
    return {
      kind: "before",
      parent: qualityNode.parentElement,
      reference: qualityNode
    };
  }

  const bottomRight = findControlBottomRightNode(host, allowDocumentFallback);
  if (bottomRight && isControlBarReady(bottomRight)) {
    return { kind: "prepend", parent: bottomRight };
  }

  if (fallbackToHost && host instanceof HTMLElement) {
    return { kind: "append", parent: host };
  }

  return null;
}

export function isControlBarItemMounted(
  node: Element | null | undefined,
  placement: ControlBarPlacement | null
): boolean {
  if (!node || !node.isConnected || !placement) {
    return false;
  }
  switch (placement.kind) {
    case "before":
      return node.parentElement === placement.parent && node.nextElementSibling === placement.reference;
    case "prepend":
    case "append":
      return node.parentElement === placement.parent;
    default: {
      const _exhaustive: never = placement;
      void _exhaustive;
      return false;
    }
  }
}

export function applyControlBarPlacement(node: Node, placement: ControlBarPlacement): boolean {
  switch (placement.kind) {
    case "before":
      if (node.parentElement !== placement.parent || node.nextSibling !== placement.reference) {
        placement.parent.insertBefore(node, placement.reference);
        return true;
      }
      return false;
    case "prepend":
      if (node.parentElement !== placement.parent || placement.parent.firstElementChild !== node) {
        placement.parent.insertBefore(node, placement.parent.firstElementChild);
        return true;
      }
      return false;
    case "append":
      if (node.parentElement !== placement.parent) {
        placement.parent.appendChild(node);
        return true;
      }
      return false;
    default: {
      const _exhaustive: never = placement;
      void _exhaustive;
      return false;
    }
  }
}

export const observePlayerContainer = biliHostAdapter.observeContainer;

export function observePlayerControls(options: {
  youtubeSelectors?: readonly string[] | undefined;
  signal: AbortSignal;
  onMutations: (records: MutationRecord[]) => void;
  onObserverChange?: (observer: MutationObserver | null) => void;
  floatingAction?: string;
}): void {
  const { signal, onMutations, youtubeSelectors, floatingAction } = options;
  let player: HostObserverHandle | undefined;
  let controls: HostObserverHandle | undefined;

  function bind(): void {
    player?.disconnect();
    controls?.disconnect();
    player = biliHostAdapter.observeContainer({
      containerSelector: youtubeSelectors ?? BILI_HOST_SELECTORS.playerPrimary,
      containerObserveOptions: {
        attributes: true,
        attributeFilter: ["class", "data-screen"],
        childList: Boolean(floatingAction)
      },
      ...(options.onObserverChange && { onObserverChange: options.onObserverChange }),
      signal,
      onMutations: (records) => {
        if (!records.length || records.some((record) =>
          record.type === "attributes" ||
          Array.from(record.removedNodes).some((node) =>
            node instanceof HTMLElement && node.dataset.biliscriptExtensionNode === floatingAction
          )
        )) onMutations(records);
      }
    });
    controls = biliHostAdapter.observeContainer({
      containerSelector: youtubeSelectors ? ".ytp-right-controls" : BILI_HOST_SELECTORS.playerControlBottomRight,
      containerObserveOptions: { childList: true },
      signal,
      onMutations
    });
  }

  function rebind(): void {
    bind();
    onMutations([]);
  }

  bind();
  contentEventBus.on("host:url-change", rebind, { signal });
  document.addEventListener("loadedmetadata", rebind, { capture: true, signal });
}
