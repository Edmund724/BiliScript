import { logWarn } from "@biliscript/core/shared/logging";
import { ALL_URLS_MATCH_PATTERN } from "../core/host-permissions.js";

export const LIVE_ROOM_ORIGIN_PATTERN = "https://live.bilibili.com/*" as const;
export const LIVE_ROOM_ENABLED = "liveRoomEnabled";
export const LIVE_ROOM_SCRIPT_ID = "biliscript-live-room" as const;

export const LIVE_ROOM_CONTENT_SCRIPT: chrome.scripting.RegisteredContentScript = {
  id: LIVE_ROOM_SCRIPT_ID,
  matches: [LIVE_ROOM_ORIGIN_PATTERN],
  js: ["entry/content-resident.iife.js", "entry/live-caption.iife.js"],
  runAt: "document_idle",
  allFrames: true,
  persistAcrossSessions: true
};

export interface LiveRoomScriptRegistrationDeps {
  preferences?: Pick<chrome.storage.StorageArea, "get" | "set">;
  permissions?: {
    contains?: (query: { origins: string[] }) => Promise<boolean>;
    onAdded?: {
      addListener: (listener: (permissions: chrome.permissions.Permissions) => void) => void;
    };
    onRemoved?: {
      addListener: (listener: (permissions: chrome.permissions.Permissions) => void) => void;
    };
  };
  scripting?: {
    getRegisteredContentScripts?: (filter?: { ids?: string[] }) => Promise<Array<{ id: string }>>;
    registerContentScripts?: (scripts: chrome.scripting.RegisteredContentScript[]) => Promise<void>;
    updateContentScripts?: (scripts: chrome.scripting.RegisteredContentScript[]) => Promise<void>;
    unregisterContentScripts?: (filter?: { ids?: string[] }) => Promise<void>;
  };
  logWarn?: (message: string, detail?: unknown) => void;
}

export interface LiveRoomScriptSyncResult {
  supported: boolean;
  granted: boolean;
  registered: boolean;
}

function defaultPermissionsApi(): LiveRoomScriptRegistrationDeps["permissions"] {
  return typeof chrome !== "undefined" ? chrome.permissions : undefined;
}

function defaultScriptingApi(): LiveRoomScriptRegistrationDeps["scripting"] {
  return typeof chrome !== "undefined" ? chrome.scripting : undefined;
}

function isDuplicateScriptError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /duplicate script id|already registered/i.test(message);
}

function isMissingScriptError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /nonexistent script id|not found|does not exist/i.test(message);
}

export function createLiveRoomScriptRegistrar(deps: LiveRoomScriptRegistrationDeps = {}) {
  const warn = deps.logWarn ?? logWarn;
  let pendingSync: Promise<LiveRoomScriptSyncResult> | null = null;
  let resyncRequested = false;

  async function syncOnce(): Promise<LiveRoomScriptSyncResult> {
    const permissions = deps.permissions ?? defaultPermissionsApi();
    const scripting = deps.scripting ?? defaultScriptingApi();
    if (typeof permissions?.contains !== "function" || typeof scripting?.registerContentScripts !== "function") {
      return { supported: false, granted: false, registered: false };
    }

    let granted = false;
    try {
      granted = Boolean(await permissions.contains({ origins: [LIVE_ROOM_ORIGIN_PATTERN] }));
      if (granted && deps.preferences) {
        const enabled = (await deps.preferences.get(LIVE_ROOM_ENABLED))[LIVE_ROOM_ENABLED];
        if (typeof enabled === "boolean") {
          granted = enabled;
        } else {
          granted = !await permissions.contains({ origins: [ALL_URLS_MATCH_PATTERN] });
          await deps.preferences.set({ [LIVE_ROOM_ENABLED]: granted });
        }
      }
    } catch (error) {
      warn("[BILISCRIPT] live room permission check failed", error);
      return { supported: true, granted: false, registered: false };
    }

    let existingIds: string[] = [];
    if (typeof scripting.getRegisteredContentScripts === "function") {
      try {
        const existing = await scripting.getRegisteredContentScripts({ ids: [LIVE_ROOM_SCRIPT_ID] });
        existingIds = Array.isArray(existing) ? existing.map((item) => item.id) : [];
      } catch (error) {
        warn("[BILISCRIPT] getRegisteredContentScripts for live room failed", error);
      }
    }
    const alreadyRegistered = existingIds.includes(LIVE_ROOM_SCRIPT_ID);

    if (granted) {
      if (alreadyRegistered) {
        if (typeof scripting.updateContentScripts === "function") {
          try {
            await scripting.updateContentScripts([{ ...LIVE_ROOM_CONTENT_SCRIPT }]);
          } catch (error) {
            warn("[BILISCRIPT] updateContentScripts for live room failed", error);
          }
        }
        return { supported: true, granted: true, registered: true };
      }
      try {
        await scripting.registerContentScripts([{ ...LIVE_ROOM_CONTENT_SCRIPT }]);
        return { supported: true, granted: true, registered: true };
      } catch (error) {
        if (isDuplicateScriptError(error)) {
          if (typeof scripting.updateContentScripts === "function") {
            try {
              await scripting.updateContentScripts([{ ...LIVE_ROOM_CONTENT_SCRIPT }]);
            } catch {
            }
          }
          return { supported: true, granted: true, registered: true };
        }
        warn("[BILISCRIPT] registerContentScripts for live room failed", error);
        return { supported: true, granted: true, registered: false };
      }
    }

    if (
      (alreadyRegistered || typeof scripting.getRegisteredContentScripts !== "function") &&
      typeof scripting.unregisterContentScripts === "function"
    ) {
      try {
        await scripting.unregisterContentScripts({ ids: [LIVE_ROOM_SCRIPT_ID] });
      } catch (error) {
        if (!isMissingScriptError(error)) {
          warn("[BILISCRIPT] unregisterContentScripts for live room failed", error);
        }
      }
    }
    return { supported: true, granted: false, registered: false };
  }

  function sync(): Promise<LiveRoomScriptSyncResult> {
    if (pendingSync) {
      resyncRequested = true;
      return pendingSync;
    }
    pendingSync = (async () => {
      let lastResult = await syncOnce();
      while (resyncRequested) {
        resyncRequested = false;
        lastResult = await syncOnce();
      }
      return lastResult;
    })().finally(() => {
      pendingSync = null;
    });
    return pendingSync;
  }

  function attachPermissionListeners(onChanged?: () => void): void {
    const permissions = deps.permissions ?? defaultPermissionsApi();
    const handlePermissionsChange = (changed: chrome.permissions.Permissions | undefined) => {
      if (!changed?.origins || changed.origins.length === 0) {
        return;
      }
      void sync();
      onChanged?.();
    };
    permissions?.onAdded?.addListener?.(handlePermissionsChange);
    permissions?.onRemoved?.addListener?.(handlePermissionsChange);
  }

  return {
    sync,
    attachPermissionListeners
  };
}

let defaultLiveRoomScriptRegistrar: ReturnType<typeof createLiveRoomScriptRegistrar> | null = null;

function getDefaultLiveRoomScriptRegistrar(): ReturnType<typeof createLiveRoomScriptRegistrar> {
  if (!defaultLiveRoomScriptRegistrar) {
    const firefox = typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox";
    defaultLiveRoomScriptRegistrar = createLiveRoomScriptRegistrar(firefox ? {} : { preferences: chrome.storage.local });
  }
  return defaultLiveRoomScriptRegistrar;
}

export function syncLiveRoomContentScriptRegistration(): Promise<LiveRoomScriptSyncResult> {
  return getDefaultLiveRoomScriptRegistrar().sync();
}

export function attachLiveRoomPermissionListeners(onChanged?: () => void): void {
  getDefaultLiveRoomScriptRegistrar().attachPermissionListeners(onChanged);
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(LIVE_ROOM_ENABLED in changes)) return;
    void syncLiveRoomContentScriptRegistration();
    onChanged?.();
  });
}
