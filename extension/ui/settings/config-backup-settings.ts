import {
  exportConfigBackup,
  formatConfigBackupFilename,
  serializeConfigBackup,
  type ConfigBackupStorageAdapter
} from "../../core/config-backup.js";
import { getErrorMessage } from "../../shared/error-helpers.js";
import type { SettingsElements } from "./elements.js";

export interface ConfigBackupSettingsController {
  dispose(): void;
}

export interface ConfigBackupSettingsDeps {
  storage?: ConfigBackupStorageAdapter;
  now?: () => Date;
  downloadFile?: (filename: string, content: string) => void;
}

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

export function bindConfigBackupSettings(
  elements: SettingsElements,
  deps: ConfigBackupSettingsDeps = {}
): ConfigBackupSettingsController {
  let disposed = false;
  let busy = false;

  const includeSecretsCheckbox = elements.configBackupIncludeSecrets;
  const secretsWarning = elements.configBackupSecretsWarning;
  const exportBtn = elements.configBackupExportBtn;
  const statusEl = elements.configBackupStatus;

  includeSecretsCheckbox.checked = false;
  secretsWarning.hidden = true;

  function showStatus(text: string, isError = false): void {
    if (disposed) return;
    statusEl.textContent = text;
    statusEl.dataset.error = isError ? "true" : "false";
    statusEl.hidden = !text;
  }

  const onIncludeSecretsChange = (): void => {
    secretsWarning.hidden = !includeSecretsCheckbox.checked;
  };

  const onExportClick = async (): Promise<void> => {
    if (disposed || busy) return;
    busy = true;
    exportBtn.disabled = true;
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
      busy = false;
      if (!disposed) {
        exportBtn.disabled = false;
      }
    }
  };

  const exportListener = (): void => {
    void onExportClick();
  };

  includeSecretsCheckbox.addEventListener("change", onIncludeSecretsChange);
  exportBtn.addEventListener("click", exportListener);

  return {
    dispose() {
      disposed = true;
      includeSecretsCheckbox.removeEventListener("change", onIncludeSecretsChange);
      exportBtn.removeEventListener("click", exportListener);
    }
  };
}
