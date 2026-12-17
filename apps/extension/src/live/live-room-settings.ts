import { installDesktopReaderControls } from "../ui/desktop-controls.js";
import { bindReaderScrollbars } from "@biliscript/reader/reader/scroll-areas";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { ensureLiveRoomSettingsStyles } from "../shared/style-injector.js";
import type { LiveSettingsTarget } from "./fullscreen-live-overlay.js";
import { getFullscreenHost } from "../bilibili/fullscreen.js";
import type { LiveChatState } from "./live-chat-controller.js";
import {
  createProviderSettingsHost,
  type ProviderSettingsHost
} from "../ui/provider-settings-host.js";
import { SETTINGS_PANEL_DOM_IDS } from "../ui/settings-panel-html.js";
import {
  getAiCredentialStatusText,
  type AiCredentialStatus
} from "@biliscript/core/settings/ai-credential-reference";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerExit
} from "@biliscript/reader/ui/trigger-motion";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { bindSubpageScrollState, type SubpageScrollStateController } from "@biliscript/reader/ui/subpage-scroll-state";

installDesktopReaderControls();

export interface LiveRoomSettingsDeps {
  getState: () => LiveChatState;
  reconnect: () => Promise<boolean>;
}

interface LiveRoomSettingsSession {
  id: number;
  dialog: HTMLDialogElement;
  view: HTMLElement;
  trigger: HTMLElement | null;
  panel: ProviderSettingsHost;
  scrollState: SubpageScrollStateController | null;
  disposeScrollbars: () => void;
  unsubscribeStorage: () => void;
}

let session: LiveRoomSettingsSession | null = null;
let nextSessionId = 0;

function setStatus(current: LiveRoomSettingsSession, message: string, isError = false): void {
  if (session !== current) return;
  const status = current.dialog.querySelector<HTMLElement>(".biliscript-live-room-settings-status");
  if (!status) return;
  status.textContent = message;
  status.dataset.error = String(isError);
}

function offerReconnect(current: LiveRoomSettingsSession, deps: LiveRoomSettingsDeps, message: string): void {
  if (session !== current) return;
  const bar = current.dialog.querySelector<HTMLElement>(".biliscript-live-room-settings-reconnect");
  const text = current.dialog.querySelector<HTMLElement>(".biliscript-live-room-settings-reconnect-text");
  const button = current.dialog.querySelector<HTMLButtonElement>(".biliscript-live-room-settings-reconnect-btn");
  if (!bar || !text || !button) return;
  text.textContent = message;
  button.textContent = deps.getState() === "connected" || deps.getState() === "connecting" ? "重新连接" : "连接";
  bar.hidden = false;
}

function syncGeminiCredential(current: LiveRoomSettingsSession, status: AiCredentialStatus | null): void {
  if (session !== current) return;
  const region = current.dialog.querySelector<HTMLElement>(".biliscript-live-room-gemini-credential");
  const reason = current.dialog.querySelector<HTMLElement>(".biliscript-live-room-gemini-credential-reason");
  const button = current.dialog.querySelector<HTMLButtonElement>(".biliscript-live-room-gemini-configure-btn");
  if (!region || !reason) return;
  region.hidden = !status || status === "ok";
  reason.textContent = status && status !== "ok" ? getAiCredentialStatusText("gemini-live", status) : "";
  if (button) {
    button.textContent = status === "unofficial" ? "新建独立官方记录" : "配置 Gemini Key";
  }
}

function createDialog(getPlayerHost: () => HTMLElement | null): HTMLDialogElement {
  const dialog = document.createElement("dialog");
  const domIds = SETTINGS_PANEL_DOM_IDS;
  dialog.id = "biliscript-live-room-settings";
  dialog.className = "biliscript-live-room-settings";
  dialog.tabIndex = -1;
  dialog.setAttribute("data-biliscript-extension-node", "live-room-settings");
  dialog.setAttribute("aria-label", "伴看平台与密钥");
  dialog.innerHTML = `
    <div id="${ids.readingView}" class="biliscript-live-room-settings-view" data-theme="dark">
      <section id="${ids.readingSettingsPanel}" class="biliscript-reading-settings-panel biliscript-subpage-scroll-host">
        <div id="${ids.readingSettingsHost}" class="biliscript-reading-settings-host biliscript-subpage-scroll-inner">
          <header class="biliscript-live-room-settings-nav-bar biliscript-subpage-nav-bar biliscript-subpage-nav-bar--close-only">
            <h2 class="biliscript-live-room-settings-title biliscript-subpage-nav-title">伴看平台与密钥</h2>
            <button type="button" class="biliscript-live-room-settings-close biliscript-subpage-nav-btn" aria-label="关闭伴看设置">${renderUiIcon("close")}</button>
          </header>
          <section class="biliscript-set-group" data-settings-section="llm">
            <div id="${domIds.liveSettingsHeader}" class="biliscript-set-header-row">
              <div class="biliscript-set-h">实时伴看平台</div>
              <button id="${domIds.addLiveProviderBtn}" class="add-property-btn" type="button">+ 添加平台</button>
            </div>
            <div class="biliscript-set-card biliscript-provider-group">
              <div id="${domIds.liveProvidersList}" class="ai-providers-list"></div>
              <p id="${domIds.liveProvidersEmpty}" class="ai-providers-empty" hidden>暂无已配置平台</p>
            </div>
            <div class="biliscript-live-room-gemini-credential" hidden>
              <span class="biliscript-live-room-gemini-credential-reason"></span>
              <button type="button" class="biliscript-live-room-gemini-configure-btn">配置 Gemini Key</button>
            </div>
            <p class="biliscript-live-room-settings-status biliscript-set-hint" role="status"></p>
            <div class="biliscript-live-room-settings-reconnect" hidden>
              <span class="biliscript-live-room-settings-reconnect-text"></span>
              <button type="button" class="biliscript-live-room-settings-reconnect-btn">重新连接</button>
            </div>
          </section>
        </div>
      </section>
    </div>
  `;
  const host = getFullscreenHost() || getPlayerHost() || document.body;
  host.querySelectorAll<HTMLElement>('.biliscript-live-room-settings[data-biliscript-closing="1"]').forEach((el) => {
    cancelTriggerExit(el);
  });
  host.appendChild(dialog);
  return dialog;
}

export async function openLiveRoomSettings(
  target: LiveSettingsTarget,
  getPlayerHost: () => HTMLElement | null,
  deps: LiveRoomSettingsDeps
): Promise<void> {
  let current = session;
  if (!current) {
    const dialog = createDialog(getPlayerHost);
    const view = dialog.querySelector<HTMLElement>(`#${ids.readingView}`);
    if (!view) {
      dialog.remove();
      return;
    }
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const id = ++nextSessionId;
    const panel = createProviderSettingsHost({
      host: view,
      mountedFamilies: ["live"],
      getEditorMountHost: () => view,
      reportMutationStatus: false,
      onStatus: (message, isError) => {
        const active = session;
        if (active?.id === id) setStatus(active, message, isError);
      },
      onGeminiCredentialStatus: (status) => {
        const active = session;
        if (active?.id === id) syncGeminiCredential(active, status);
      },
      onMutated: ({ kind }) => {
        const active = session;
        if (!active || active.id !== id || (kind !== "live" && kind !== "ai")) return;
        offerReconnect(
          active,
          deps,
          kind === "ai" ? "Gemini Key 已保存，重新连接后生效" : "平台设置已保存，重新连接后生效"
        );
      }
    });
    const settingsPanel = dialog.querySelector<HTMLElement>(`#${ids.readingSettingsPanel}`);
    const scrollState = settingsPanel
      ? bindSubpageScrollState(settingsPanel, {
          attribute: "data-biliscript-scrolled",
          extraAttributes: ["data-biliscript-settings-scrolled"]
        })
      : null;
    const created: LiveRoomSettingsSession = {
      id,
      dialog,
      view,
      trigger,
      panel,
      scrollState,
      disposeScrollbars: bindReaderScrollbars(view),
      unsubscribeStorage: () => {}
    };
    current = created;
    session = created;
    created.unsubscribeStorage = watchStorageKeys((changes, areaName) => {
      if (session !== created) return;
      if (areaName === "sync" && changes.activeLiveProviderId) {
        offerReconnect(created, deps, "伴看平台已切换，重新连接后生效；当前连接保持不变");
      }
      void created.panel.load();
    }, {
      sync: ["liveProviders", "activeLiveProviderId"],
      local: ["liveProviderKeys"]
    });
    dialog.querySelector<HTMLButtonElement>(".biliscript-live-room-settings-close")
      ?.addEventListener("click", () => closeLiveRoomSettings());
    dialog.querySelector<HTMLButtonElement>(".biliscript-live-room-gemini-configure-btn")
      ?.addEventListener("click", () => void created.panel.openLiveTarget("gemini-key"));
    dialog.querySelector<HTMLButtonElement>(".biliscript-live-room-settings-reconnect-btn")
      ?.addEventListener("click", async () => {
        if (session !== created) return;
        const button = dialog.querySelector<HTMLButtonElement>(".biliscript-live-room-settings-reconnect-btn");
        if (!button || button.disabled) return;
        button.disabled = true;
        button.setAttribute("aria-busy", "true");
        setStatus(created, "正在按当前伴看平台重新连接...");
        try {
          const started = await deps.reconnect();
          if (session !== created) return;
          if (started) {
            closeLiveRoomSettings();
            return;
          }
          setStatus(created, "未能启动伴看，请检查设置后重试", true);
        } catch (error) {
          const message =
            error instanceof Error
              ? error.message
              : typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
                ? error.message
                : "";
          if (session === created) setStatus(created, message || "重新连接失败", true);
        } finally {
          if (session === created) {
            button.disabled = false;
            button.removeAttribute("aria-busy");
          }
        }
      });
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeLiveRoomSettings();
    });
    dialog.addEventListener("close", () => {
      if (session === created) closeLiveRoomSettings();
    });
  }

  await ensureLiveRoomSettingsStyles();
  if (session !== current) return;
  if (!current.dialog.open) {
    const host = current.dialog.parentElement;
    if (host) {
      host.querySelectorAll<HTMLElement>('.biliscript-live-room-settings[data-biliscript-closing="1"]').forEach((el) => {
        cancelTriggerExit(el);
      });
    }
    const settingsPanel = current.dialog.querySelector<HTMLElement>(`#${ids.readingSettingsPanel}`);
    if (settingsPanel) {
      settingsPanel.scrollTop = 0;
    }
    current.scrollState?.reset();
    current.dialog.showModal();
    animateTriggerEnter({
      target: current.dialog,
      trigger: current.trigger,
      fallbackOrigin: "top right",
      fromScale: 0.94,
      durationMs: 200
    });
    current.dialog.focus({ preventScroll: true });
  }
  await current.panel.load();
  if (session !== current) return;
  current.scrollState?.sync();
  await current.panel.openLiveTarget(target);
}

export function closeLiveRoomSettings(): void {
  const current = session;
  if (!current) return;
  session = null;
  nextSessionId += 1;
  current.scrollState?.reset();
  current.scrollState?.destroy();
  current.disposeScrollbars();
  current.scrollState = null;
  current.unsubscribeStorage();
  current.panel.dispose();
  if (current.trigger?.isConnected) current.trigger.focus({ preventScroll: true });
  animateTriggerExit({
    target: current.dialog,
    trigger: current.trigger,
    fallbackOrigin: "top right",
    toScale: 0.95,
    durationMs: 140,
    onFinish: () => {
      if (current.dialog.open) current.dialog.close();
      current.dialog.remove();
    }
  });
}
