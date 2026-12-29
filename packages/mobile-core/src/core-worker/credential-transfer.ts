import { SILICONFLOW_TRANSLATE_PROVIDER_ID } from "@biliscript/core/ai/subtitle-translate-config";
import {
  isSafeTransferMetadata, parseTransferEntries, transferSecrets, type TransferEntry
} from "@biliscript/core/settings/credential-transfer";
import type { AndroidSettingsCommands, TransferPreviewEntry } from "../settings-contract";
import { listPresets, normalize, type Family, type Provider, type Providers } from "./providers";
import { finishTask, pendingTask, stageTask } from "./storage";

function invalid(): never {
  throw new Error("凭据包无效，请在电脑上重新选择平台并生成二维码。");
}

function providerFor(entry: TransferEntry): Provider {
  if (entry.kind === "translation") {
    const preset = listPresets("ai").find(item => item.id === SILICONFLOW_TRANSLATE_PROVIDER_ID);
    if (!preset) return invalid();
    return normalize("ai", { ...preset, apiKey: entry.apiKey }, []);
  }
  const input = {
    id: entry.id, presetId: entry.presetId, name: entry.name, baseUrl: entry.baseUrl,
    enabled: entry.enabled, apiKey: entry.apiKey
  };
  if (entry.kind === "ai") {
    return normalize("ai", {
      ...input, protocol: entry.protocol, models: entry.models, requiresKey: entry.requiresKey
    }, []);
  }
  if (entry.kind === "search") return normalize("search", { ...input, type: entry.type }, []);
  return normalize("asr", {
    ...input, type: entry.type, model: entry.model, supportsTimestamps: entry.supportsTimestamps
  }, []);
}

interface Candidate {
  family: Family;
  row: Provider;
  previous: Provider | undefined;
  preview: TransferPreviewEntry;
}

function candidates(text: string, config: Providers): Candidate[] {
  try {
    const entries = parseTransferEntries(text);
    if (!entries) return invalid();
    const rows = entries.map(entry => ({ kind: entry.kind, row: providerFor(entry) }));
    const secrets = rows.flatMap(({ row }) => transferSecrets(row.apiKey));
    const seen = new Set<string>();
    return rows.map(({ kind, row }, index): Candidate => {
      const family: Family = kind === "translation" ? "ai" : kind;
      const { id, name, baseUrl } = row;
      if (!isSafeTransferMetadata(row, secrets)) return invalid();
      const identity = family + ":" + id;
      if (seen.has(identity)) return invalid();
      seen.add(identity);
      const previous = config[family].find(item => item.id === id);
      const status = !previous ? "add" :
        previous.baseUrl === baseUrl && previous.apiKey === row.apiKey ? "keep" : "conflict";
      return {
        family, row, previous,
        preview: { index, kind, name, baseUrl, previousBaseUrl: previous?.baseUrl ?? "", status }
      };
    });
  } catch {
    return invalid();
  }
}

function validateSelection(rows: Candidate[], selected: number[], replacements: number[], config: Providers) {
  const confirmed = new Set(replacements);
  if (!selected.length || new Set(selected).size !== selected.length || confirmed.size !== replacements.length) {
    return invalid();
  }
  const changes = selected.map(index => {
    if (!Number.isInteger(index) || !rows[index]) return invalid();
    const item = rows[index];
    if (item.preview.status === "keep" || (item.preview.status === "conflict") !== confirmed.has(index)) {
      return invalid();
    }
    confirmed.delete(index);
    const current = config[item.family].find(row => row.id === item.row.id);
    if (JSON.stringify(current) !== JSON.stringify(item.previous)) {
      throw new Error("本机平台已变更，请重新接收并核对。");
    }
    return item;
  });
  if (confirmed.size) return invalid();
  return changes;
}

type TransferCommands = Pick<AndroidSettingsCommands, "previewTransfer" | "confirmTransfer" | "cancelTransfer">;

export function createTransferCommands<T extends Providers & { settings: { asrSiliconFlowPaidConfirmed?: boolean; liveCaptionCloudConfirmedProviderId?: string } }>(
  read: () => Promise<T>, save: (config: T) => Promise<void>
): TransferCommands {
  let pending: { token: string; timer: ReturnType<typeof setTimeout> } | undefined;

  function take(token: string) {
    if (!pending || pending.token !== token) return;
    clearTimeout(pending.timer);
    pending = undefined;
    const active = pendingTask<{ rows: Candidate[]; expiresAtMillis: number }>("transfer", token);
    finishTask("transfer", token);
    return active;
  }

  return {
    async previewTransfer(token, text, expiresAtMillis) {
      if (pending) take(pending.token);
      const rows = candidates(text, await read());
      const remaining = expiresAtMillis - Date.now();
      if (!token || !Number.isSafeInteger(expiresAtMillis) || remaining <= 0) return invalid();
      const timer = setTimeout(() => take(token), remaining);
      stageTask("transfer", token, { rows, expiresAtMillis });
      pending = { token, timer };
      return rows.map(item => ({ ...item.preview }));
    },
    async cancelTransfer(token) {
      take(token);
    },
    async confirmTransfer(token, selected, replacements) {
      const active = take(token);
      const config = await read();
      if (!active || active.expiresAtMillis <= Date.now()) return invalid();
      const changes = validateSelection(active.rows, selected, replacements, config);
      for (const { family, row } of changes) {
        const rows = config[family];
        const index = rows.findIndex(item => item.id === row.id);
        if (index < 0) rows.push(row);
        else rows[index] = row;
        if (family === "asr") {
          config.settings.asrSiliconFlowPaidConfirmed = false;
          config.settings.liveCaptionCloudConfirmedProviderId = "";
        }
      }
      await save(config);
    }
  };
}
