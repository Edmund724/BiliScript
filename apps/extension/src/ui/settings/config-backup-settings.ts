import {
  CONFIG_BACKUP_MAX_BYTES,
  ConfigBackupImportError,
  exportConfigBackup,
  formatConfigBackupFilename,
  hasLocalProviderSecrets,
  importConfigBackup,
  parseAndValidateConfigBackup,
  scanMissingHostPermissions,
  serializeConfigBackup,
  type ConfigBackupImportMode,
  type ConfigBackupStorageAdapter,
  type ImportConfigBackupResult,
  type ValidatedConfigBackup
} from "../../core/config-backup.js";
import {
  checkHostPermissionViaBackground,
  requestProviderOriginsViaBackground,
  type HostPermissionResult,
  type ProviderOriginsProxyResult
} from "../../core/host-permissions.js";
import { activeById } from "@biliscript/reader/shared/active-host";
import { isElementNode } from "@biliscript/reader/shared/cross-doc";
import { ids as sharedIds } from "@biliscript/reader/shared/dom-ids";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { mountPanelModalShell, type PanelModalShell } from "@biliscript/reader/ui/focus-scope";
import { initToggleSwitch, syncToggleSwitch } from "@biliscript/reader/ui/toggle-switch";
import { invalidatePanelUndoAction } from "@biliscript/reader/ui/undo-capsule";
import type { SettingsElements } from "./elements.js";

export interface ConfigBackupSettingsController {
  dispose(): void;
}

export interface ConfigBackupImportDialogContext {
  validated: ValidatedConfigBackup;
  hasLocalSecrets: boolean;
}

export interface ConfigBackupSettingsDeps {
  storage?: ConfigBackupStorageAdapter;
  now?: () => Date;
  downloadFile?: (filename: string, content: string) => void;
  mountHost?: HTMLElement;
  confirmImport?: (ctx: ConfigBackupImportDialogContext) => Promise<ConfigBackupImportMode | null>;
  onImported?: (result: ImportConfigBackupResult) => Promise<void> | void;
  onImportRollback?: (error: ConfigBackupImportError) => Promise<void> | void;
  checkHostPermission?: (target: unknown) => Promise<HostPermissionResult>;
  requestProviderOrigins?: (baseUrls: string[]) => Promise<ProviderOriginsProxyResult>;
}

let nextImportDialogId = 0;

function defaultDownloadJsonFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
      }
    }, 1000);
  }
}

function openConfigBackupImportDialog(
  ctx: ConfigBackupImportDialogContext,
  mountHostOverride?: HTMLElement,
  returnFocus?: HTMLElement | null
): { promise: Promise<ConfigBackupImportMode | null>; close: () => void } {
  const mountHost = mountHostOverride || activeById(sharedIds.readingView) || document.body;
  const { summary } = ctx.validated;
  const dialogId = `config-backup-import-dialog-${++nextImportDialogId}`;
  const modeGroupName = `${dialogId}-mode`;
  const showStripWarningWhenOverwrite = !summary.includesSecrets && ctx.hasLocalSecrets;
  const packageTypeLabel = summary.includesSecrets ? "含密钥备份包" : "脱敏包（不含 API Key）";

  let settled = false;
  let shell: PanelModalShell | null = null;
  let resolvePromise: (mode: ConfigBackupImportMode | null) => void = () => {};

  const settle = (mode: ConfigBackupImportMode | null): void => {
    if (settled) return;
    settled = true;
    const activeShell = shell;
    shell = null;
    try {
      activeShell?.dispose();
    } catch {
    } finally {
      resolvePromise(mode);
    }
  };

  shell = mountPanelModalShell({
    mountHost,
    hostClassName: "confirm-dialog-host biliscript-config-backup-dialog-host",
    dialogSelector: ".confirm-dialog",
    initialFocusSelector: ".confirm-dialog-cancel",
    ...(returnFocus !== undefined ? { returnFocus } : {}),
    html: `
    <div class="confirm-dialog-mask" data-backup-dialog-action="cancel"></div>
    <section class="confirm-dialog biliscript-config-backup-dialog" role="dialog" aria-modal="true" aria-labelledby="${dialogId}-title" tabindex="-1">
      <h2 class="confirm-dialog-title" id="${dialogId}-title">导入配置备份</h2>
      <p class="confirm-dialog-message">包内包含 ${summary.providerCount} 个平台配置、${summary.slashSkillCount} 个自定义 / 技能（${escapeHtml(packageTypeLabel)}）。</p>
      <div class="biliscript-config-backup-mode-group" role="radiogroup" aria-label="导入模式">
        <label class="biliscript-config-backup-mode-option">
          <input type="radio" name="${modeGroupName}" value="merge" checked />
          <span class="biliscript-config-backup-mode-copy">
            <strong>合并配置（推荐）</strong>
            <span>保留本机已有 API Key 与独有平台，同名 / 技能更新、新技能追加</span>
          </span>
        </label>
        <label class="biliscript-config-backup-mode-option">
          <input type="radio" name="${modeGroupName}" value="overwrite" />
          <span class="biliscript-config-backup-mode-copy">
            <strong>完全覆盖</strong>
            <span>以备份包内容完整替换本机对应配置</span>
          </span>
        </label>
      </div>
      <p class="biliscript-config-backup-dialog-warning" role="alert" hidden>当前导入的是脱敏配置包，选择「完全覆盖」将清空本机已保存的 API Key。</p>
      <footer class="confirm-dialog-foot">
        <button type="button" class="confirm-dialog-cancel" data-backup-dialog-action="cancel">取消</button>
        <button type="button" class="confirm-dialog-confirm" data-backup-dialog-action="confirm">确认导入</button>
      </footer>
    </section>`,
    isTopLayer: () => !settled,
    onRequestDismiss: () => settle(null),
    onForceDismiss: () => settle(null)
  });

  const warningEl = shell.host.querySelector<HTMLElement>(".biliscript-config-backup-dialog-warning");
  const confirmBtn = shell.host.querySelector<HTMLButtonElement>('[data-backup-dialog-action="confirm"]');

  const readSelectedMode = (): ConfigBackupImportMode => {
    const checked = shell?.host.querySelector<HTMLInputElement>(`input[name="${modeGroupName}"]:checked`);
    return checked?.value === "overwrite" ? "overwrite" : "merge";
  };

  const syncModeUi = (): void => {
    const mode = readSelectedMode();
    if (warningEl) {
      warningEl.hidden = !(showStripWarningWhenOverwrite && mode === "overwrite");
    }
    if (confirmBtn) {
      confirmBtn.classList.toggle("confirm-dialog-confirm-danger", mode === "overwrite");
    }
  };

  syncModeUi();

  shell.host.addEventListener("change", (event) => {
    if (isElementNode(event.target) && event.target.matches(`input[name="${modeGroupName}"]`)) {
      syncModeUi();
    }
  });

  shell.host.addEventListener("click", (event) => {
    const action = isElementNode(event.target)
      ? event.target.closest<HTMLElement>("[data-backup-dialog-action]")?.dataset.backupDialogAction
      : undefined;
    if (action === "confirm") {
      settle(readSelectedMode());
    } else if (action === "cancel") {
      settle(null);
    }
  });

  const promise = new Promise<ConfigBackupImportMode | null>((resolve) => {
    resolvePromise = resolve;
  });

  return {
    promise,
    close: () => settle(null)
  };
}

export function bindConfigBackupSettings(
  elements: SettingsElements,
  deps: ConfigBackupSettingsDeps = {}
): ConfigBackupSettingsController {
  let disposed = false;
  let busy = false;
  let importDialogOpen = false;
  let grantingOrigins = false;
  let grantSeq = 0;
  let pendingMissingOrigins: string[] = [];
  let activeDialogClose: (() => void) | null = null;

  const includeSecretsCheckbox = elements.configBackupIncludeSecrets;
  const exportBtn = elements.configBackupExportBtn;
  const importBtn = elements.configBackupImportBtn;
  const fileInput = elements.configBackupFileInput;
  const statusEl = elements.configBackupStatus;
  const grantOriginsBtn = elements.configBackupGrantOriginsBtn;
  const statusRow = statusEl.closest<HTMLElement>(".biliscript-config-backup-status-row");

  const checkHostPermission = deps.checkHostPermission ?? checkHostPermissionViaBackground;
  const requestProviderOrigins = deps.requestProviderOrigins ?? requestProviderOriginsViaBackground;

  function syncStatusRowVisibility(): void {
    if (statusRow) {
      statusRow.hidden = statusEl.hidden && grantOriginsBtn.hidden;
    }
  }

  includeSecretsCheckbox.checked = false;
  initToggleSwitch(includeSecretsCheckbox);
  syncToggleSwitch(includeSecretsCheckbox);
  grantOriginsBtn.hidden = true;
  syncStatusRowVisibility();

  function renderGrantOriginsButton(): void {
    if (disposed) return;
    if (pendingMissingOrigins.length === 0) {
      grantOriginsBtn.hidden = true;
      grantOriginsBtn.disabled = false;
      grantOriginsBtn.removeAttribute("aria-busy");
      grantOriginsBtn.textContent = "";
      syncStatusRowVisibility();
      return;
    }
    grantOriginsBtn.hidden = false;
    grantOriginsBtn.disabled = grantingOrigins;
    if (grantingOrigins) {
      grantOriginsBtn.setAttribute("aria-busy", "true");
    } else {
      grantOriginsBtn.removeAttribute("aria-busy");
    }
    grantOriginsBtn.textContent = grantingOrigins
      ? "等待授权…"
      : `一键授权新域名（${pendingMissingOrigins.length} 个）`;
    syncStatusRowVisibility();
  }

  function clearPendingMissingOrigins(): void {
    grantSeq += 1;
    pendingMissingOrigins = [];
    grantingOrigins = false;
    renderGrantOriginsButton();
  }

  function setBusyState(nextBusy: boolean, action?: "export" | "import"): void {
    busy = nextBusy;
    if (!disposed) {
      exportBtn.disabled = nextBusy;
      importBtn.disabled = nextBusy;
      if (nextBusy && action === "export") {
        exportBtn.setAttribute("aria-busy", "true");
        importBtn.removeAttribute("aria-busy");
      } else if (nextBusy && action === "import") {
        importBtn.setAttribute("aria-busy", "true");
        exportBtn.removeAttribute("aria-busy");
      } else {
        exportBtn.removeAttribute("aria-busy");
        importBtn.removeAttribute("aria-busy");
      }
    }
  }

  function showStatus(text: string, isError = false): void {
    if (disposed) return;
    statusEl.setAttribute("role", isError ? "alert" : "status");
    statusEl.setAttribute("aria-live", isError ? "assertive" : "polite");
    statusEl.textContent = text;
    statusEl.dataset.error = isError ? "true" : "false";
    statusEl.hidden = !text;
    syncStatusRowVisibility();
  }

  const onExportClick = async (): Promise<void> => {
    if (disposed || busy || importDialogOpen) return;
    clearPendingMissingOrigins();
    setBusyState(true, "export");
    try {
      const includesSecrets = includeSecretsCheckbox.checked;
      const now = deps.now ? deps.now() : new Date();
      const backup = await exportConfigBackup({
        includesSecrets,
        ...(deps.storage ? { storage: deps.storage } : {}),
        now
      });
      if (disposed) return;
      const filename = formatConfigBackupFilename(includesSecrets, now);
      const serialized = serializeConfigBackup(backup);
      (deps.downloadFile ?? defaultDownloadJsonFile)(filename, serialized);
      showStatus(
        includesSecrets
          ? `已导出含密钥配置：${filename}（请妥善保管，切勿公开分享）`
          : `已导出脱敏配置：${filename}`
      );
    } catch (error) {
      showStatus(`导出配置失败：${getErrorMessage(error)}`, true);
    } finally {
      setBusyState(false);
    }
  };

  const onImportBtnClick = (): void => {
    if (disposed || busy || importDialogOpen) return;
    fileInput.value = "";
    fileInput.click();
  };

  const onFileSelected = async (): Promise<void> => {
    if (disposed || busy || importDialogOpen) return;
    const file = fileInput.files?.[0];
    fileInput.value = "";
    if (!file) return;

    if (file.size > CONFIG_BACKUP_MAX_BYTES) {
      clearPendingMissingOrigins();
      showStatus("配置文件超过 1 MB 上限，已取消导入", true);
      return;
    }

    clearPendingMissingOrigins();
    setBusyState(true, "import");
    try {
      const rawText = await file.text();
      if (disposed) return;

      const parsed = parseAndValidateConfigBackup(rawText);
      if (!parsed.ok) {
        showStatus(`导入失败：${parsed.error}`, true);
        return;
      }

      const localHasSecrets = await hasLocalProviderSecrets(deps.storage);
      if (disposed) return;

      let chosenMode: ConfigBackupImportMode | null = null;
      importDialogOpen = true;
      setBusyState(false);
      try {
        if (deps.confirmImport) {
          chosenMode = await deps.confirmImport({
            validated: parsed,
            hasLocalSecrets: localHasSecrets
          });
        } else {
          const dialog = openConfigBackupImportDialog(
            { validated: parsed, hasLocalSecrets: localHasSecrets },
            deps.mountHost,
            importBtn
          );
          activeDialogClose = dialog.close;
          try {
            chosenMode = await dialog.promise;
          } finally {
            if (activeDialogClose === dialog.close) {
              activeDialogClose = null;
            }
          }
        }
      } finally {
        importDialogOpen = false;
      }

      if (disposed || !chosenMode) {
        return;
      }

      setBusyState(true, "import");

      const result = await importConfigBackup(parsed, {
        mode: chosenMode,
        ...(deps.storage ? { storage: deps.storage } : {})
      });
      invalidatePanelUndoAction({ kind: "slash-skill" });
      if (disposed) return;

      await deps.onImported?.(result);
      if (disposed) return;

      const modeText = chosenMode === "overwrite" ? "完全覆盖" : "合并";
      showStatus(
        `已${modeText}导入配置（共 ${result.providerCount} 个平台、${result.slashSkillCount} 个自定义 / 技能）`
      );

      const missingOrigins = await scanMissingHostPermissions(
        result.enabledOriginPatterns,
        checkHostPermission
      );
      if (disposed) return;
      pendingMissingOrigins = missingOrigins;
      renderGrantOriginsButton();
    } catch (error) {
      clearPendingMissingOrigins();
      if (error instanceof ConfigBackupImportError) {
        try {
          await deps.onImportRollback?.(error);
        } catch {
        }
      }
      if (!disposed) {
        showStatus(`导入配置失败：${getErrorMessage(error)}`, true);
      }
    } finally {
      setBusyState(false);
    }
  };

  const onGrantOriginsClick = (): void => {
    if (disposed || grantingOrigins || pendingMissingOrigins.length === 0) return;
    const seq = ++grantSeq;
    const originsToRequest = [...pendingMissingOrigins];
    grantingOrigins = true;
    renderGrantOriginsButton();

    const requestPromise = requestProviderOrigins(originsToRequest);

    void requestPromise
      .then(async (resp) => {
        if (disposed || seq !== grantSeq) return;
        grantingOrigins = false;
        if (resp?.ok) {
          pendingMissingOrigins = [];
          renderGrantOriginsButton();
          showStatus(`已授权全部新域名权限（共 ${originsToRequest.length} 个），可立即使用。`);
          return;
        }
        const remaining = await scanMissingHostPermissions(originsToRequest, checkHostPermission);
        if (disposed || seq !== grantSeq) return;
        pendingMissingOrigins = remaining;
        renderGrantOriginsButton();
        if (remaining.length === 0) {
          showStatus("新域名权限已全部就绪。");
        } else {
          showStatus(
            `仍有 ${remaining.length} 个域名未授权，可再次点击授权，或稍后在调用时就地授权。`,
            true
          );
        }
      })
      .catch(async (error) => {
        if (disposed || seq !== grantSeq) return;
        grantingOrigins = false;
        const remaining = await scanMissingHostPermissions(originsToRequest, checkHostPermission).catch(
          () => originsToRequest
        );
        if (disposed || seq !== grantSeq) return;
        pendingMissingOrigins = remaining;
        renderGrantOriginsButton();
        showStatus(`域名权限申请失败：${getErrorMessage(error)}`, true);
      });
  };

  const exportListener = (): void => {
    void onExportClick();
  };
  const fileChangeListener = (): void => {
    void onFileSelected();
  };

  exportBtn.addEventListener("click", exportListener);
  importBtn.addEventListener("click", onImportBtnClick);
  fileInput.addEventListener("change", fileChangeListener);
  grantOriginsBtn.addEventListener("click", onGrantOriginsClick);

  return {
    dispose() {
      disposed = true;
      activeDialogClose?.();
      activeDialogClose = null;
      exportBtn.removeEventListener("click", exportListener);
      importBtn.removeEventListener("click", onImportBtnClick);
      fileInput.removeEventListener("change", fileChangeListener);
      grantOriginsBtn.removeEventListener("click", onGrantOriginsClick);
    }
  };
}
