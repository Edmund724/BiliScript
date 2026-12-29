import { normalizeSettingField } from "@biliscript/core/settings/schema";
import { contentEventBus } from "../shared/content-event-bus.js";
import type { DisposableContext } from "../shared/disposable-context.js";
import { setBiliSidePanelStyles } from "../shared/style-injector.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { BILI_HOST_SELECTORS } from "./host-selectors.js";

const KEY = "biliSidePanelReduceMargins";
const MODE = "data-biliscript-bili-side-layout";
const WIDTH = "--biliscript-bili-side-width";
const PLAYER = `:is(.video-container-v1, .playlist-container) ${BILI_HOST_SELECTORS.playerBpxContainer}`;

function observeLayout(scope: DisposableContext): void {
  const root = document.documentElement;
  let player: Element | null = null;
  const syncWidth = () => {
    if (!player) return;
    const width = root.clientWidth + "px";
    if (root.style.getPropertyValue(WIDTH) !== width) root.style.setProperty(WIDTH, width);
  };
  const syncMode = () => {
    const screen = player?.getAttribute("data-screen");
    if (screen === "mini") return;
    if (screen === "normal" || screen === "wide") root.setAttribute(MODE, screen);
    else root.removeAttribute(MODE);
  };
  const observer = new MutationObserver(syncMode);
  const setPlayer = (next: Element | null) => {
    if (next === player) return;
    observer.disconnect();
    player = next;
    root.removeAttribute(MODE);
    setBiliSidePanelStyles(!!player);
    if (!player) {
      root.style.removeProperty(WIDTH);
      return;
    }
    observer.observe(player, { attributeFilter: ["data-screen"] });
    syncWidth();
    syncMode();
  };
  const bindPlayer = () => setPlayer(document.querySelector(PLAYER));
  scope.track(() => setPlayer(null));
  scope.addListener(document, "loadstart", bindPlayer, { capture: true });
  contentEventBus.on("clip:switch-settled", bindPlayer, { signal: scope.signal });
  scope.addListener(window, "resize", syncWidth);
  bindPlayer();
}

export function bindBiliSidePanelLayout(scope: DisposableContext): void {
  let layout: DisposableContext | undefined;
  let pending = true;
  const update = (value: unknown) => {
    pending = false;
    const enabled = normalizeSettingField(KEY, value);
    if (enabled === Boolean(layout)) return;
    layout?.dispose();
    layout = enabled ? scope.createChild() : undefined;
    if (layout) observeLayout(layout);
  };
  scope.track(watchStorageKeys(changes => update(changes[KEY]?.newValue), { sync: [KEY] }));
  void chrome.storage.sync.get(KEY).then(data => {
    if (pending && !scope.disposed) update(data[KEY]);
  }).catch(() => {});
}
