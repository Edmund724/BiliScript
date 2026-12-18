import type { ImagePart } from "@biliscript/core/ai/types";
import { getReaderShellState, isReaderViewOpen, state } from "@biliscript/reader/state/page-state";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { getReaderActiveScriptTab, type ReaderScriptTab } from "@biliscript/reader/state/tab-state";
import { activeById } from "@biliscript/reader/shared/active-host";
import { resolveSettingsViewFromDomId } from "@biliscript/reader/ui/settings/sections";
import { replaceReaderModeUrl } from "../../bilibili/reader-url.js";
import { isReaderMode, stripReaderModeUrl } from "../../bilibili/video-id-shared.js";
import { isNativeSidePanelHost } from "../../shared/runtime-capabilities.js";
import type {
  SidePanelMigrationChatDraft,
  SidePanelMigrationDraftImage,
  SidePanelMigrationSnapshot,
  SidePanelMigrationTab
} from "../../shared/side-panel-protocol.js";
import { ensureReaderChatTab } from "../chat/lazy-tab.js";
import { ensureReaderShell } from "../lazy-shell.js";
import { activateScriptTab } from "../script-tab-activation.js";
import { closeReaderSettingsMode, openReaderSettingsMode } from "../settings-mode.js";

export interface ChatMigrationHooks {
  getActiveConversationId: () => string | undefined;
  getDraftText: () => string;
  getDraftImages: () => ImagePart[];
}

export interface SettingsMigrationHooks {
  getActiveSection: () => string | undefined;
}

interface SidePanelMigrationHooksSlot {
  chat: ChatMigrationHooks | null;
  settings: SettingsMigrationHooks | null;
}

const MIGRATION_HOOKS_SLOT_KEY = "__BILISCRIPT_SIDE_PANEL_MIGRATION_HOOKS__";

declare global {
  var __BILISCRIPT_SIDE_PANEL_MIGRATION_HOOKS__: SidePanelMigrationHooksSlot | undefined;
}

function getHooksSlot(): SidePanelMigrationHooksSlot {
  let slot = globalThis[MIGRATION_HOOKS_SLOT_KEY];
  if (!slot) {
    slot = { chat: null, settings: null };
    globalThis[MIGRATION_HOOKS_SLOT_KEY] = slot;
  }
  return slot;
}

export function registerChatMigrationHooks(hooks: ChatMigrationHooks | null): () => void {
  const slot = getHooksSlot();
  slot.chat = hooks;
  return () => {
    if (getHooksSlot().chat === hooks) {
      getHooksSlot().chat = null;
    }
  };
}

export function registerSettingsMigrationHooks(hooks: SettingsMigrationHooks | null): () => void {
  const slot = getHooksSlot();
  slot.settings = hooks;
  return () => {
    if (getHooksSlot().settings === hooks) {
      getHooksSlot().settings = null;
    }
  };
}

export function imagePartToMigrationDraftImage(part: ImagePart): SidePanelMigrationDraftImage {
  const mimeType = String(part.mime || "image/png").trim() || "image/png";
  const raw = String(part.data || "");
  const dataUrl = raw.startsWith("data:") ? raw : `data:${mimeType};base64,${raw}`;
  return { dataUrl, mimeType };
}

export function migrationDraftImageToImagePart(
  image: SidePanelMigrationDraftImage
): ImagePart | null {
  const rawUrl = String(image.dataUrl || "").trim();
  if (!rawUrl) {
    return null;
  }
  const match = /^data:([^;,]+);base64,(.*)$/i.exec(rawUrl);
  if (match) {
    const mime = String(image.mimeType || match[1] || "image/png").trim() || "image/png";
    const data = match[2] || "";
    return data ? { mime, data } : null;
  }
  const mime = String(image.mimeType || "image/png").trim() || "image/png";
  return { mime, data: rawUrl };
}

function detectSettingsSectionFromDom(): string | undefined {
  const host = activeById(ids.readingSettingsHost);
  const visible = host?.querySelector<HTMLElement>(".biliscript-settings-view:not([hidden])");
  if (!visible?.id) {
    return undefined;
  }
  return resolveSettingsViewFromDomId(visible.id);
}

function normalizeMigrationTab(tab: SidePanelMigrationTab | undefined): ReaderScriptTab {
  if (tab === "overview" || tab === "chat") {
    return tab;
  }
  return "subtitle";
}

export function captureReaderMigrationSnapshot(): SidePanelMigrationSnapshot {
  const slot = getHooksSlot();
  const activeTab: ReaderScriptTab = getReaderActiveScriptTab();

  const rawConvId = slot.chat?.getActiveConversationId?.();
  const activeConversationId =
    typeof rawConvId === "string" && rawConvId.trim().length > 0 ? rawConvId.trim() : undefined;

  const domInput = activeById(ids.readingChatInput, "textarea");
  const draftText =
    slot.chat !== null ? slot.chat.getDraftText() : (domInput?.value ?? "");
  const draftImages = (slot.chat?.getDraftImages() ?? []).map(imagePartToMigrationDraftImage);

  let chatDraft: SidePanelMigrationChatDraft | undefined;
  if (draftText.length > 0 || draftImages.length > 0) {
    chatDraft = {
      text: draftText,
      ...(draftImages.length > 0 ? { images: draftImages } : {})
    };
  }

  const settingsOpen = Boolean(state.reader.readingSettingsExpanded);
  const section = settingsOpen
    ? (slot.settings?.getActiveSection() ?? detectSettingsSectionFromDom())
    : undefined;

  return {
    activeTab,
    ...(activeConversationId ? { activeConversationId } : {}),
    ...(chatDraft ? { chatDraft } : {}),
    settings: {
      open: settingsOpen,
      ...(section ? { section } : {})
    }
  };
}

export async function applyReaderMigrationSnapshot(
  snapshot: SidePanelMigrationSnapshot
): Promise<void> {
  const targetTab = normalizeMigrationTab(snapshot.activeTab);
  await activateScriptTab(targetTab, { consumeIntent: false, persist: true });

  const hasChatDraft = Boolean(
    snapshot.chatDraft &&
      (snapshot.chatDraft.text.length > 0 ||
        (Array.isArray(snapshot.chatDraft.images) && snapshot.chatDraft.images.length > 0))
  );
  if (snapshot.activeConversationId || hasChatDraft) {
    const chat = await ensureReaderChatTab();
    await chat.applyMigrationState({
      ...(snapshot.activeConversationId
        ? { activeConversationId: snapshot.activeConversationId }
        : {}),
      ...(snapshot.chatDraft ? { chatDraft: snapshot.chatDraft } : {})
    });
  }

  if (snapshot.settings?.open) {
    openReaderSettingsMode();
    const settingsPanel = await import("../../ui/settings-panel.js");
    await settingsPanel.openSettingsSection(snapshot.settings.section);
  } else if (snapshot.settings?.open === false && state.reader.readingSettingsExpanded) {
    closeReaderSettingsMode({ restoreFocus: false });
  }
}

export async function closeOverlayForSidePanelMigration(): Promise<void> {
  if (isNativeSidePanelHost()) {
    return;
  }
  if (isReaderMode()) {
    replaceReaderModeUrl(stripReaderModeUrl(location.href));
  }
  if (!isReaderViewOpen() && getReaderShellState() !== "entering") {
    return;
  }
  const shell = await ensureReaderShell();
  await shell.exitReaderShell({ reason: "migration", skipTransition: true });
  if (isReaderMode()) {
    replaceReaderModeUrl(stripReaderModeUrl(location.href));
  }
}
