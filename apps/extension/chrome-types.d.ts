declare namespace browser.sidebarAction {
  function setPanel(details: { tabId?: number; panel: string | null }): Promise<void>;
  function open(): Promise<void>;
  function isOpen(details: { windowId: number }): Promise<boolean>;
  function close(): Promise<void>;
}

declare namespace browser.permissions {
  function request(permissions: { data_collection: string[] }): Promise<boolean>;
}

declare namespace chrome {
  namespace runtime {
    interface LastError {
      message?: string;
    }

    interface Manifest {
      version: string;
      host_permissions?: string[];
      sidebar_action?: { default_panel: string };
    }

    interface MessageSender {
      tab?: tabs.Tab;
      frameId?: number;
      origin?: string;
      id?: string;
      url?: string;
    }

    type SendMessageCallback = (response?: unknown) => void;

    const lastError: LastError | undefined;

    function getManifest(): Manifest;
    function getURL(path: string): string;
    function connect(connectInfo: { name: string }): Port;
    function sendMessage(message: unknown): Promise<unknown>;
    function sendMessage(message: unknown, responseCallback?: SendMessageCallback): void;
    function getContexts(query: {
      contextTypes?: string[];
      documentUrls?: string[];
      windowIds?: number[];
    }): Promise<unknown[]>;

    interface Port {
      name: string;
      sender?: MessageSender;
      postMessage(message: unknown): void;
      disconnect(): void;
      onMessage: {
        addListener(listener: (message: unknown) => void): void;
        removeListener(listener: (message: unknown) => void): void;
      };
      onDisconnect: {
        addListener(listener: () => void): void;
        removeListener(listener: () => void): void;
      };
    }

    interface OnConnect {
      addListener(listener: (port: Port) => void): void;
      removeListener(listener: (port: Port) => void): void;
    }

    interface OnMessage {
      addListener(
        listener: (message: unknown, sender: MessageSender, sendResponse: SendMessageCallback) => boolean | void
      ): void;
      removeListener(
        listener: (message: unknown, sender: MessageSender, sendResponse: SendMessageCallback) => boolean | void
      ): void;
    }

    type OnInstalledReasonValue =
      | "install"
      | "update"
      | "chrome_update"
      | "shared_module_update";

    const OnInstalledReason:
      | {
          readonly INSTALL: "install";
          readonly UPDATE: "update";
          readonly CHROME_UPDATE: "chrome_update";
          readonly SHARED_MODULE_UPDATE: "shared_module_update";
        }
      | undefined;

    interface OnInstalledDetails {
      reason: OnInstalledReasonValue;
      previousVersion?: string;
      id?: string;
    }

    interface OnInstalled {
      addListener(listener: (details: OnInstalledDetails) => void): void;
    }

    interface OnStartup {
      addListener(listener: () => void): void;
    }

    const id: string;
    const onConnect: OnConnect;
    const onMessage: OnMessage;
    const onInstalled: OnInstalled;
    const onStartup: OnStartup;
  }

  namespace action {
    interface OnClickedEvent {
      addListener(listener: (tab: tabs.Tab) => void): void;
    }

    interface BadgeTextDetails {
      tabId?: number;
      text: string;
    }

    interface BadgeBackgroundColorDetails {
      tabId?: number;
      color: string | [number, number, number, number];
    }

    interface TitleDetails {
      tabId?: number;
      title: string;
    }

    function setBadgeText(details: BadgeTextDetails): Promise<void>;
    function setBadgeBackgroundColor(details: BadgeBackgroundColorDetails): Promise<void>;
    function setTitle(details: TitleDetails): Promise<void>;

    const onClicked: OnClickedEvent;
  }

  namespace commands {
    interface Command {
      name?: string;
      description?: string;
      shortcut?: string;
    }

    interface OnCommandEvent {
      addListener(listener: (command: string, tab?: tabs.Tab) => void): void;
    }

    const onCommand: OnCommandEvent;
    function getAll(): Promise<Command[]>;
  }

  namespace contextMenus {
    interface OnClickData {
      menuItemId: number | string;
      selectionText?: string;
      editable: boolean;
      pageUrl?: string;
    }

    function create(properties: {
      id: string;
      title: string;
      contexts: ("action" | "selection")[];
      visible?: boolean;
      documentUrlPatterns?: string[];
    }): number | string;
    function update(id: string, properties: { visible: boolean }): Promise<void>;
    const onClicked: {
      addListener(listener: (info: OnClickData, tab?: tabs.Tab) => void): void;
    };
  }

  namespace extension {
    const inIncognitoContext: boolean;
    function isAllowedFileSchemeAccess(): Promise<boolean>;
  }

  namespace tabs {
    function connect(tabId: number, connectInfo: { name: string; frameId: number }): runtime.Port;

    interface Tab {
      id?: number;
      windowId?: number;
      active?: boolean;
      incognito?: boolean;
      pinned?: boolean;
      mutedInfo?: { muted: boolean; extensionId?: string };
      discarded?: boolean;
      status?: string;
      pendingUrl?: string;
      url?: string;
      title?: string;
    }

    interface CreateProperties {
      url?: string;
      active?: boolean;
      windowId?: number;
    }

    interface UpdateProperties {
      url?: string;
      active?: boolean;
      muted?: boolean;
    }

    interface OnCreatedEvent {
      addListener(listener: (tab: Tab) => void): void;
      removeListener(listener: (tab: Tab) => void): void;
    }

    interface OnActivatedEvent {
      addListener(listener: (info: { tabId: number; windowId: number }) => void): void;
      removeListener(listener: (info: { tabId: number; windowId: number }) => void): void;
    }

    interface OnUpdatedEvent {
      addListener(listener: (tabId: number, changeInfo: { status?: string; url?: string; title?: string }, tab: Tab) => void): void;
      removeListener(listener: (tabId: number, changeInfo: { status?: string; url?: string; title?: string }, tab: Tab) => void): void;
    }

    interface OnRemovedEvent {
      addListener(listener: (tabId: number, removeInfo: { windowId?: number; isWindowClosing?: boolean }) => void): void;
      removeListener(listener: (tabId: number, removeInfo: { windowId?: number; isWindowClosing?: boolean }) => void): void;
    }

    function get(tabId: number): Promise<Tab>;
    function getCurrent(): Promise<Tab | undefined>;
    function query(queryInfo: {
      active?: boolean;
      currentWindow?: boolean;
      windowId?: number;
      windowType?: "normal";
      url?: string | string[];
    }): Promise<Tab[]>;
    function create(createProperties: CreateProperties): Promise<Tab>;
    function update(tabId: number, updateProperties: UpdateProperties): Promise<Tab>;
    function remove(tabId: number): Promise<void>;
    function reload(tabId: number): Promise<void>;
    function captureVisibleTab(
      windowId: number,
      options?: { format?: "jpeg" | "png"; quality?: number }
    ): Promise<string>;
    function sendMessage(tabId: number, message: unknown, responseCallback?: (response: unknown) => void): void;
    function sendMessage(tabId: number, message: unknown, options: { frameId: number }): Promise<unknown>;

    const onCreated: OnCreatedEvent;
    const onActivated: OnActivatedEvent;
    const onDetached: {
      addListener(listener: (tabId: number) => void): void;
    };
    const onUpdated: OnUpdatedEvent;
    const onRemoved: OnRemovedEvent;
  }

  namespace alarms {
    interface Alarm {
      name: string;
    }

    interface OnAlarm {
      addListener(listener: (alarm: Alarm) => void): void;
    }

    function create(name: string, alarmInfo: { periodInMinutes: number } | { when: number }): Promise<void>;
    function clear(name: string): Promise<boolean>;
    const onAlarm: OnAlarm;
  }

  namespace storage {
    type AreaName = "local" | "sync" | "session" | "managed";

    interface StorageArea {
      get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
      getKeys?(): Promise<string[]>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    }

    interface StorageChange {
      oldValue?: unknown;
      newValue?: unknown;
    }

    interface OnChangedEvent {
      addListener(
        listener: (changes: Record<string, StorageChange>, areaName: AreaName) => void
      ): void;
      removeListener(
        listener: (changes: Record<string, StorageChange>, areaName: AreaName) => void
      ): void;
    }

    const sync: StorageArea;
    const local: StorageArea;
    const session: StorageArea | undefined;
    const onChanged: OnChangedEvent;
  }

  namespace windows {
    type CreateType = "normal" | "popup" | "panel";
    type WindowState = "normal" | "minimized" | "maximized" | "fullscreen";

    interface Window {
      id?: number;
      incognito?: boolean;
      focused?: boolean;
      top?: number;
      left?: number;
      width?: number;
      height?: number;
      type?: string;
      state?: WindowState;
    }

    interface CreateData {
      url?: string | string[];
      type?: CreateType;
      width?: number;
      height?: number;
      focused?: boolean;
      state?: WindowState;
    }

    interface UpdateInfo {
      focused?: boolean;
      width?: number;
      height?: number;
      left?: number;
      top?: number;
      state?: WindowState;
    }

    interface OnRemovedEvent {
      addListener(listener: (windowId: number) => void): void;
      removeListener(listener: (windowId: number) => void): void;
    }

    interface OnBoundsChangedEvent {
      addListener(listener: (win: Window) => void): void;
      removeListener(listener: (win: Window) => void): void;
    }

    const onBoundsChanged: OnBoundsChangedEvent;

    function get(windowId: number): Promise<Window>;
    function getCurrent(): Promise<Window>;
    function create(createData?: CreateData): Promise<Window>;
    function update(windowId: number, updateInfo: UpdateInfo): Promise<Window>;
    function remove(windowId: number): Promise<void>;
    const onRemoved: OnRemovedEvent;
  }

  namespace permissions {
    interface Permissions {
      origins?: string[];
      permissions?: string[];
    }

    interface PermissionsEvent {
      addListener(listener: (permissions: Permissions) => void): void;
      removeListener(listener: (permissions: Permissions) => void): void;
    }

    function contains(permissions: Permissions): Promise<boolean>;
    function request(permissions: Permissions): Promise<boolean>;
    function remove(permissions: Permissions): Promise<boolean>;
    const onAdded: PermissionsEvent;
    const onRemoved: PermissionsEvent;
  }

  namespace downloads {
    type FilenameConflictAction = "uniquify" | "overwrite" | "prompt";
    interface DownloadOptions {
      url: string;
      filename?: string;
      saveAs?: boolean;
      conflictAction?: FilenameConflictAction;
    }
    function download(options: DownloadOptions): Promise<number>;
  }

  namespace scripting {
    type ExecutionWorld = "ISOLATED" | "MAIN";

    interface InjectionTarget {
      tabId: number;
      frameIds?: number[];
      allFrames?: boolean;
    }

    interface InjectionResult {
      result?: unknown;
    }

    interface RegisteredContentScript {
      id: string;
      matches?: string[];
      excludeMatches?: string[];
      css?: string[];
      js?: string[];
      allFrames?: boolean;
      persistAcrossSessions?: boolean;
      runAt?: "document_start" | "document_end" | "document_idle";
      world?: ExecutionWorld;
    }

    interface ContentScriptFilter {
      ids?: string[];
    }

    function executeScript(injection: {
      target: InjectionTarget;
      files: string[];
      world?: ExecutionWorld;
    }): Promise<InjectionResult[]>;
    function executeScript(injection: {
      target: InjectionTarget;
      func: () => unknown;
      world?: ExecutionWorld;
    }): Promise<InjectionResult[]>;
    function executeScript(injection: {
      target: InjectionTarget;
      func: (...args: never[]) => unknown;
      args?: unknown[];
      world?: ExecutionWorld;
    }): Promise<InjectionResult[]>;
    function insertCSS(injection: { target: InjectionTarget; files: string[] }): Promise<void>;
    function removeCSS(injection: { target: InjectionTarget; files: string[] }): Promise<void>;
    function getRegisteredContentScripts(filter?: ContentScriptFilter): Promise<RegisteredContentScript[]>;
    function registerContentScripts(scripts: RegisteredContentScript[]): Promise<void>;
    function updateContentScripts(scripts: RegisteredContentScript[]): Promise<void>;
    function unregisterContentScripts(filter?: ContentScriptFilter): Promise<void>;
  }

  namespace offscreen {
    type Reason =
      | "TESTING"
      | "AUDIO_PLAYBACK"
      | "IFRAME_SCRIPTING"
      | "DOM_SCRAPING"
      | "BLOBS"
      | "DOM_PARSER"
      | "USER_MEDIA"
      | "DISPLAY_MEDIA"
      | "WEB_RTC"
      | "CLIPBOARD"
      | "LOCAL_STORAGE"
      | "WORKERS"
      | "BATTERY_STATUS"
      | "MATCH_MEDIA"
      | "GEOLOCATION";

    interface CreateDocumentOptions {
      url: string;
      reasons: Reason[];
      justification: string;
    }

    function createDocument(options: CreateDocumentOptions): Promise<void>;
    function closeDocument(): Promise<void>;
  }

  namespace tts {
    interface TtsEvent {
      type: string;
    }

    interface TtsVoice {
      voiceName?: string;
      lang?: string;
      remote?: boolean;
    }

    interface SpeakOptions {
      voiceName?: string;
      lang?: string;
      rate?: number;
      volume?: number;
      onEvent?: (event: TtsEvent) => void;
    }

    function getVoices(): Promise<TtsVoice[]>;
    function speak(text: string, options?: SpeakOptions): Promise<void>;
    function stop(): void;
  }

  namespace declarativeNetRequest {
    interface SessionRule {
      id: number;
    }

    interface ModifyHeaderInfo {
      header: string;
      operation: string;
      value?: string;
    }

    interface RuleAction {
      type: string;
      requestHeaders?: ModifyHeaderInfo[];
      responseHeaders?: ModifyHeaderInfo[];
    }

    interface RuleCondition {
      urlFilter?: string;
      requestDomains?: string[];
      initiatorDomains?: string[];
      tabIds?: number[];
      resourceTypes: string[];
    }

    interface Rule {
      id: number;
      priority?: number;
      action: RuleAction;
      condition: RuleCondition;
    }

    function getSessionRules(): Promise<SessionRule[]>;

    function updateSessionRules(options: {
      removeRuleIds?: number[];
      addRules?: Rule[];
    }): Promise<void>;
  }

  namespace sidePanel {
    interface PanelOptions {
      tabId?: number;
      path?: string;
      enabled?: boolean;
    }

    interface GetPanelOptions {
      tabId?: number;
    }

    interface PanelBehavior {
      openPanelOnActionClick?: boolean;
    }

    interface OpenOptions {
      tabId?: number;
      windowId?: number;
    }

    interface PanelClosedInfo {
      windowId: number;
      tabId?: number;
      path: string;
    }

    interface PanelClosedEvent {
      addListener(listener: (info: PanelClosedInfo) => void): void;
      removeListener?(listener: (info: PanelClosedInfo) => void): void;
    }

    function setOptions(options: PanelOptions): Promise<void>;
    function getOptions(options: GetPanelOptions): Promise<PanelOptions>;
    function setPanelBehavior(behavior: PanelBehavior): Promise<void>;
    function getPanelBehavior(): Promise<PanelBehavior>;
    function open(options: OpenOptions): Promise<void>;
    const onClosed: PanelClosedEvent | undefined;
  }
}

interface DocumentPictureInPictureOptions {
  width?: number;
  height?: number;
  disallowReturnToOpener?: boolean;
  preferInitialWindowPlacement?: boolean;
}

interface DocumentPictureInPicture {
  readonly window?: Window | null;
  requestWindow(options?: DocumentPictureInPictureOptions): Promise<Window>;
}

interface Window {
  __BILISCRIPT_CONTENT_SCRIPT_LOADED__?: string;
  documentPictureInPicture?: DocumentPictureInPicture;
}

var __BILISCRIPT_CONTENT_SCRIPT_LOADED__: string | undefined;
