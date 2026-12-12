import { getErrorMessage } from "../shared/error-helpers.js";
import type { StorageArea } from "../shared/storage-area.js";
import type { KnownSettings } from "./defaults.js";
import { normalizeBaseUrl } from "./presets.js";

export const CONFIG_BACKUP_APP = "biliscript" as const;
export const CONFIG_BACKUP_SCHEMA_VERSION = 1 as const;
export const CONFIG_BACKUP_MAX_BYTES = 1024 * 1024;

export type BackupProviderKeys = Record<string, string>;

export interface BackupProviderBase {
  id: string;
}

export interface MergeableBackupProvider extends BackupProviderBase {
  presetId: string;
  baseUrl: string;
  type?: string;
  protocol?: string;
}

export type ExportedBackupProvider<T extends BackupProviderBase = BackupProviderBase> = T & {
  apiKey: string;
};

export interface BackupSlashSkillLike {
  id: string;
  command: string;
}

export interface BiliScriptConfigBackupProvidersV1<
  TAi extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TAsr extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TLive extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TSearch extends BackupProviderBase = BackupProviderBase & Record<string, unknown>
> {
  ai?: Array<ExportedBackupProvider<TAi>>;
  asr?: Array<ExportedBackupProvider<TAsr>>;
  live?: Array<ExportedBackupProvider<TLive>>;
  search?: Array<ExportedBackupProvider<TSearch>>;
  searchOrder?: string[];
  subtitleTranslateSiliconFlowKey?: string;
}

export interface BiliScriptConfigBackupMcpToolPrefsV1 {
  enabled: boolean;
}

export interface BiliScriptConfigBackupV1<
  TAi extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TAsr extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TLive extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TSearch extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TSkill extends BackupSlashSkillLike = BackupSlashSkillLike & Record<string, unknown>
> {
  app: typeof CONFIG_BACKUP_APP;
  schemaVersion: typeof CONFIG_BACKUP_SCHEMA_VERSION;
  exportedAt: string;
  includesSecrets: boolean;
  settings: Partial<KnownSettings>;
  providers?: BiliScriptConfigBackupProvidersV1<TAi, TAsr, TLive, TSearch>;
  slashSkills?: TSkill[];
  mcpToolPrefs?: BiliScriptConfigBackupMcpToolPrefsV1;
}

export type ConfigBackupImportMode = "merge" | "overwrite";

export interface ConfigBackupSummary {
  providerCount: number;
  slashSkillCount: number;
  includesSecrets: boolean;
}

export interface ValidatedConfigBackup<
  TAi extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TAsr extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TLive extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TSearch extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TSkill extends BackupSlashSkillLike = BackupSlashSkillLike & Record<string, unknown>
> {
  backup: BiliScriptConfigBackupV1<TAi, TAsr, TLive, TSearch, TSkill>;
  summary: ConfigBackupSummary;
}

export type ParseConfigBackupResult<
  TAi extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TAsr extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TLive extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TSearch extends BackupProviderBase = BackupProviderBase & Record<string, unknown>,
  TSkill extends BackupSlashSkillLike = BackupSlashSkillLike & Record<string, unknown>
> =
  | ({ ok: true } & ValidatedConfigBackup<TAi, TAsr, TLive, TSearch, TSkill>)
  | { ok: false; error: string };

export type ConfigBackupStorageAreaName = "sync" | "local";

export interface ConfigBackupStorageAdapter {
  sync: StorageArea;
  local: StorageArea;
}

export interface BackupAreaSnapshot {
  existingValues: Record<string, unknown>;
  absentKeys: string[];
}

export interface BackupStorageWriteStep {
  areaName: ConfigBackupStorageAreaName;
  area: StorageArea;
  affectedKeys: string[];
  snapshot: BackupAreaSnapshot;
  apply: () => Promise<void>;
}

const utf8Encoder = new TextEncoder();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readProviderKeysMap(raw: unknown): BackupProviderKeys {
  if (!isPlainRecord(raw)) {
    return {};
  }
  const out: BackupProviderKeys = {};
  for (const [id, val] of Object.entries(raw)) {
    const trimmedId = String(id || "").trim();
    const trimmedVal = String(val || "").trim();
    if (trimmedId && trimmedVal) {
      out[trimmedId] = trimmedVal;
    }
  }
  return out;
}

export function formatConfigBackupFilename(includesSecrets: boolean, now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const suffix = includesSecrets ? "-with-keys" : "";
  return `biliscript-config${suffix}-${year}-${month}-${day}.json`;
}

export function serializeConfigBackup<
  TAi extends BackupProviderBase,
  TAsr extends BackupProviderBase,
  TLive extends BackupProviderBase,
  TSearch extends BackupProviderBase,
  TSkill extends BackupSlashSkillLike
>(backup: BiliScriptConfigBackupV1<TAi, TAsr, TLive, TSearch, TSkill>): string {
  return `${JSON.stringify(backup, null, 2)}\n`;
}

export function buildExportedProviderList<T extends BackupProviderBase>(
  rawList: unknown,
  normalize: (item: unknown) => T | null,
  keys: BackupProviderKeys,
  options: {
    includesSecrets: boolean;
    redactSecret?: (provider: T) => boolean;
    enrich?: (provider: T) => T;
  }
): Array<ExportedBackupProvider<T>> {
  const list = Array.isArray(rawList) ? rawList : [];
  const out: Array<ExportedBackupProvider<T>> = [];
  for (const item of list) {
    const normalized = normalize(item);
    if (!normalized) {
      continue;
    }
    const enriched = options.enrich ? options.enrich(normalized) : normalized;
    const allowSecret = options.includesSecrets && !options.redactSecret?.(enriched);
    out.push({
      ...enriched,
      apiKey: allowSecret ? keys[enriched.id] || "" : ""
    });
  }
  return out;
}

export function redactConfigBackup<
  TAi extends BackupProviderBase,
  TAsr extends BackupProviderBase,
  TLive extends BackupProviderBase,
  TSearch extends BackupProviderBase,
  TSkill extends BackupSlashSkillLike
>(
  backup: BiliScriptConfigBackupV1<TAi, TAsr, TLive, TSearch, TSkill>
): BiliScriptConfigBackupV1<TAi, TAsr, TLive, TSearch, TSkill> {
  const providers = backup.providers
    ? {
        ...(backup.providers.ai
          ? { ai: backup.providers.ai.map((item) => ({ ...item, apiKey: "" })) }
          : {}),
        ...(backup.providers.asr
          ? { asr: backup.providers.asr.map((item) => ({ ...item, apiKey: "" })) }
          : {}),
        ...(backup.providers.live
          ? { live: backup.providers.live.map((item) => ({ ...item, apiKey: "" })) }
          : {}),
        ...(backup.providers.search
          ? { search: backup.providers.search.map((item) => ({ ...item, apiKey: "" })) }
          : {}),
        ...(backup.providers.searchOrder ? { searchOrder: [...backup.providers.searchOrder] } : {}),
        ...(backup.providers.subtitleTranslateSiliconFlowKey !== undefined
          ? { subtitleTranslateSiliconFlowKey: "" }
          : {})
      }
    : undefined;

  return {
    ...backup,
    includesSecrets: false,
    ...(providers ? { providers } : {})
  };
}

function readTrimmedApiKey(item: unknown): string {
  if (!isPlainRecord(item) || typeof item.apiKey !== "string") {
    return "";
  }
  return item.apiKey.trim();
}

export function parseProviderBackupList<T extends BackupProviderBase>(
  rawList: unknown,
  normalize: (item: unknown) => T | null,
  options: { stripKey?: (provider: T) => boolean } = {}
): Array<ExportedBackupProvider<T>> {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const seenIds = new Set<string>();
  const out: Array<ExportedBackupProvider<T>> = [];
  for (const item of rawList) {
    const normalized = normalize(item);
    if (!normalized || seenIds.has(normalized.id)) {
      continue;
    }
    seenIds.add(normalized.id);
    const apiKey = options.stripKey?.(normalized) ? "" : readTrimmedApiKey(item);
    out.push({ ...normalized, apiKey });
  }
  return out;
}

export interface ConfigBackupValidationCodecs<
  TAi extends BackupProviderBase,
  TAsr extends BackupProviderBase,
  TLive extends BackupProviderBase,
  TSearch extends BackupProviderBase,
  TSkill extends BackupSlashSkillLike
> {
  normalizeSettingsPatch: (raw: Record<string, unknown>) => Partial<KnownSettings>;
  normalizeAiProvider: (item: unknown) => TAi | null;
  normalizeAsrProvider: (item: unknown) => TAsr | null;
  normalizeLiveProvider: (item: unknown) => TLive | null;
  shouldStripLiveKey?: (provider: TLive) => boolean;
  normalizeSearchProvider: (item: unknown) => TSearch | null;
  normalizeSlashSkills: (raw: unknown) => TSkill[];
}

export function parseAndValidateConfigBackupCore<
  TAi extends BackupProviderBase,
  TAsr extends BackupProviderBase,
  TLive extends BackupProviderBase,
  TSearch extends BackupProviderBase,
  TSkill extends BackupSlashSkillLike
>(
  rawText: string,
  codecs: ConfigBackupValidationCodecs<TAi, TAsr, TLive, TSearch, TSkill>
): ParseConfigBackupResult<TAi, TAsr, TLive, TSearch, TSkill> {
  if (typeof rawText !== "string") {
    return { ok: false, error: "配置文件内容无效" };
  }
  if (utf8Encoder.encode(rawText).length > CONFIG_BACKUP_MAX_BYTES) {
    return { ok: false, error: "配置文件超过 1 MB 上限，已取消导入" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "文件不是有效的 JSON 格式" };
  }

  if (!isPlainRecord(parsed)) {
    return { ok: false, error: "配置文件顶层结构必须为 JSON 对象" };
  }

  if (parsed.app !== CONFIG_BACKUP_APP) {
    return { ok: false, error: "该文件不是 BiliScript 配置备份包" };
  }

  if (parsed.schemaVersion !== CONFIG_BACKUP_SCHEMA_VERSION) {
    return { ok: false, error: "不支持的配置备份版本（仅支持 schemaVersion: 1）" };
  }

  if (parsed.settings !== undefined && !isPlainRecord(parsed.settings)) {
    return { ok: false, error: "配置备份包中的 settings 字段格式无效" };
  }

  const settings = codecs.normalizeSettingsPatch(isPlainRecord(parsed.settings) ? parsed.settings : {});
  const includesSecrets = parsed.includesSecrets === true;
  const exportedAt =
    typeof parsed.exportedAt === "string" && parsed.exportedAt.trim()
      ? parsed.exportedAt.trim()
      : new Date().toISOString();

  const rawProviders = isPlainRecord(parsed.providers) ? parsed.providers : undefined;
  const ai = parseProviderBackupList(rawProviders?.ai, codecs.normalizeAiProvider);
  const asr = parseProviderBackupList(rawProviders?.asr, codecs.normalizeAsrProvider);
  const live = parseProviderBackupList(
    rawProviders?.live,
    codecs.normalizeLiveProvider,
    codecs.shouldStripLiveKey ? { stripKey: codecs.shouldStripLiveKey } : {}
  );
  const search = parseProviderBackupList(rawProviders?.search, codecs.normalizeSearchProvider);
  const searchOrder = Array.isArray(rawProviders?.searchOrder)
    ? rawProviders.searchOrder.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  const subtitleTranslateSiliconFlowKey =
    typeof rawProviders?.subtitleTranslateSiliconFlowKey === "string"
      ? rawProviders.subtitleTranslateSiliconFlowKey.trim()
      : "";

  const slashSkills =
    parsed.slashSkills !== undefined ? codecs.normalizeSlashSkills(parsed.slashSkills) : undefined;

  const mcpToolPrefs =
    isPlainRecord(parsed.mcpToolPrefs) && typeof parsed.mcpToolPrefs.enabled === "boolean"
      ? { enabled: parsed.mcpToolPrefs.enabled }
      : undefined;

  const backup: BiliScriptConfigBackupV1<TAi, TAsr, TLive, TSearch, TSkill> = {
    app: CONFIG_BACKUP_APP,
    schemaVersion: CONFIG_BACKUP_SCHEMA_VERSION,
    exportedAt,
    includesSecrets,
    settings,
    ...(rawProviders
      ? {
          providers: {
            ai,
            asr,
            live,
            search,
            searchOrder,
            subtitleTranslateSiliconFlowKey
          }
        }
      : {}),
    ...(slashSkills !== undefined ? { slashSkills } : {}),
    ...(mcpToolPrefs !== undefined ? { mcpToolPrefs } : {})
  };

  return {
    ok: true,
    backup,
    summary: {
      providerCount: ai.length + asr.length + live.length + search.length,
      slashSkillCount: slashSkills?.length ?? 0,
      includesSecrets
    }
  };
}

function normalizedUrlKey(baseUrl: string): string {
  return normalizeBaseUrl(baseUrl).toLowerCase();
}

function providerDiscriminator(provider: MergeableBackupProvider): string {
  return String(provider.type || provider.protocol || "").trim().toLowerCase();
}

export function mergeProviderFamily<T extends MergeableBackupProvider>(
  existingList: readonly T[],
  existingKeys: BackupProviderKeys,
  incomingList: ReadonlyArray<ExportedBackupProvider<T>>,
  stripApiKey: (item: ExportedBackupProvider<T>) => T
): { list: T[]; keys: BackupProviderKeys } {
  const matchedExistingIds = new Set<string>();
  const nextList: T[] = [];
  const nextKeys: BackupProviderKeys = {};

  function findMatch(incoming: T): T | undefined {
    const byId = existingList.find((item) => !matchedExistingIds.has(item.id) && item.id === incoming.id);
    if (byId) return byId;

    const incomingPreset = String(incoming.presetId || "").trim();
    if (incomingPreset && incomingPreset !== "custom") {
      const incomingDisc = providerDiscriminator(incoming);
      const byPreset = existingList.find(
        (item) =>
          !matchedExistingIds.has(item.id) &&
          item.presetId === incomingPreset &&
          (!incomingDisc || !providerDiscriminator(item) || providerDiscriminator(item) === incomingDisc)
      );
      if (byPreset) return byPreset;
    }

    const incomingUrl = normalizedUrlKey(incoming.baseUrl);
    if (incomingUrl) {
      const incomingDisc = providerDiscriminator(incoming);
      const byUrl = existingList.find(
        (item) =>
          !matchedExistingIds.has(item.id) &&
          normalizedUrlKey(item.baseUrl) === incomingUrl &&
          providerDiscriminator(item) === incomingDisc
      );
      if (byUrl) return byUrl;
    }

    return undefined;
  }

  for (const incoming of incomingList) {
    const incomingKey = incoming.apiKey;
    const matched = findMatch(incoming);
    if (matched) {
      matchedExistingIds.add(matched.id);
    }
    const cleanProvider = stripApiKey(incoming);
    nextList.push(cleanProvider);

    const preservedKey = matched ? existingKeys[matched.id] || "" : "";
    const resolvedKey = incomingKey || preservedKey;
    if (resolvedKey) {
      nextKeys[cleanProvider.id] = resolvedKey;
    }
  }

  const usedIds = new Set(nextList.map((item) => item.id));
  for (const existing of existingList) {
    if (matchedExistingIds.has(existing.id) || usedIds.has(existing.id)) {
      continue;
    }
    nextList.push(existing);
    const preserved = existingKeys[existing.id];
    if (preserved) {
      nextKeys[existing.id] = preserved;
    }
  }

  return { list: nextList, keys: nextKeys };
}

export function overwriteProviderFamily<T extends BackupProviderBase>(
  incomingList: ReadonlyArray<ExportedBackupProvider<T>>,
  stripApiKey: (item: ExportedBackupProvider<T>) => T
): { list: T[]; keys: BackupProviderKeys } {
  const nextList: T[] = [];
  const nextKeys: BackupProviderKeys = {};
  for (const incoming of incomingList) {
    const clean = stripApiKey(incoming);
    nextList.push(clean);
    if (incoming.apiKey) {
      nextKeys[clean.id] = incoming.apiKey;
    }
  }
  return { list: nextList, keys: nextKeys };
}

export function mergeSlashSkillsByCommand<T extends BackupSlashSkillLike>(
  existing: readonly T[],
  incoming: readonly T[],
  normalizeList: (items: T[]) => T[]
): T[] {
  const byCommand = new Map<string, T>();
  const order: string[] = [];
  for (const skill of existing) {
    byCommand.set(skill.command, skill);
    order.push(skill.command);
  }
  for (const skill of incoming) {
    const prev = byCommand.get(skill.command);
    if (prev) {
      byCommand.set(skill.command, {
        ...skill,
        id: prev.id
      });
    } else {
      byCommand.set(skill.command, skill);
      order.push(skill.command);
    }
  }
  const merged = order
    .map((command) => byCommand.get(command))
    .filter((skill): skill is T => Boolean(skill));
  return normalizeList(merged);
}

function cloneSnapshotValue<T>(value: T): T {
  return structuredClone(value);
}

export function captureBackupAreaSnapshot(
  raw: Record<string, unknown> | undefined,
  keys: readonly string[]
): BackupAreaSnapshot {
  const existingValues: Record<string, unknown> = {};
  const absentKeys: string[] = [];
  for (const key of keys) {
    if (raw && Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined) {
      existingValues[key] = cloneSnapshotValue(raw[key]);
    } else {
      absentKeys.push(key);
    }
  }
  return { existingValues, absentKeys };
}

export function pickBackupAreaSnapshot(
  full: BackupAreaSnapshot,
  keys: readonly string[]
): BackupAreaSnapshot {
  const existingValues: Record<string, unknown> = {};
  const absentKeys: string[] = [];
  const absentSet = new Set(full.absentKeys);
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(full.existingValues, key)) {
      existingValues[key] = cloneSnapshotValue(full.existingValues[key]);
    } else if (absentSet.has(key)) {
      absentKeys.push(key);
    }
  }
  return { existingValues, absentKeys };
}

export function matchesBackupAreaSnapshot(
  current: Record<string, unknown> | undefined,
  snapshot: BackupAreaSnapshot
): boolean {
  for (const key of snapshot.absentKeys) {
    if (current && Object.prototype.hasOwnProperty.call(current, key) && current[key] !== undefined) {
      return false;
    }
  }
  for (const [key, expected] of Object.entries(snapshot.existingValues)) {
    if (!current || !Object.prototype.hasOwnProperty.call(current, key)) {
      return false;
    }
    if (JSON.stringify(current[key]) !== JSON.stringify(expected)) {
      return false;
    }
  }
  return true;
}

export async function restoreBackupAreaSnapshot(
  area: StorageArea,
  snapshot: BackupAreaSnapshot
): Promise<void> {
  let firstError: unknown = null;
  if (snapshot.absentKeys.length > 0 && typeof area.remove === "function") {
    try {
      await area.remove(snapshot.absentKeys);
    } catch (error) {
      firstError = error;
    }
  }
  if (Object.keys(snapshot.existingValues).length > 0) {
    try {
      await area.set(cloneSnapshotValue(snapshot.existingValues));
    } catch (error) {
      if (firstError === null) {
        firstError = error;
      }
    }
  }
  if (firstError !== null) {
    throw firstError;
  }
}

export function formatConfigBackupWriteError(
  error: unknown,
  failedArea: ConfigBackupStorageAreaName,
  rollbackSucceeded: boolean
): string {
  const rawMessage = getErrorMessage(error, "").trim();
  let reason: string;
  if (/QUOTA_BYTES_PER_ITEM/i.test(rawMessage)) {
    reason = "同步存储单项超过 8 KB 配额上限";
  } else if (/MAX_WRITE_OPERATIONS/i.test(rawMessage)) {
    reason = "同步存储写入过于频繁（触发浏览器限流）";
  } else if (/QUOTA_BYTES|QuotaExceeded/i.test(rawMessage)) {
    reason =
      failedArea === "sync"
        ? "同步存储空间不足（超出配额上限）"
        : "本地存储空间不足（超出配额上限）";
  } else {
    const areaLabel = failedArea === "sync" ? "同步存储" : "本地存储";
    reason = rawMessage ? `${areaLabel}写入失败（${rawMessage}）` : `${areaLabel}写入失败`;
  }
  const suffix = rollbackSucceeded
    ? "已自动回滚至导入前状态"
    : "自动回滚未完全成功，请检查配置状态";
  return `${reason}，${suffix}`;
}

export class ConfigBackupImportError extends Error {
  readonly failedArea: ConfigBackupStorageAreaName;
  readonly rolledBack: boolean;
  readonly rollbackSucceeded: boolean;
  readonly causeError: unknown;
  readonly rollbackErrors: unknown[];

  constructor(
    causeError: unknown,
    failedArea: ConfigBackupStorageAreaName,
    rollbackErrors: unknown[] = []
  ) {
    const rollbackSucceeded = rollbackErrors.length === 0;
    super(formatConfigBackupWriteError(causeError, failedArea, rollbackSucceeded));
    this.name = "ConfigBackupImportError";
    this.failedArea = failedArea;
    this.rolledBack = true;
    this.rollbackSucceeded = rollbackSucceeded;
    this.causeError = causeError;
    this.rollbackErrors = rollbackErrors;
  }
}

export async function executeTransactionalBackupWrites(
  steps: readonly BackupStorageWriteStep[]
): Promise<void> {
  const committedSteps: BackupStorageWriteStep[] = [];
  let failedStep: BackupStorageWriteStep | null = null;
  let writeError: unknown = null;

  for (const step of steps) {
    try {
      await step.apply();
      committedSteps.push(step);
    } catch (error) {
      failedStep = step;
      writeError = error;
      break;
    }
  }

  if (!failedStep) {
    return;
  }

  const rollbackErrors: unknown[] = [];
  let failedStepMutated = false;
  try {
    const currentAfterFail = await failedStep.area.get(failedStep.affectedKeys);
    failedStepMutated = !matchesBackupAreaSnapshot(currentAfterFail, failedStep.snapshot);
  } catch {
    failedStepMutated = true;
  }
  if (failedStepMutated) {
    try {
      await restoreBackupAreaSnapshot(failedStep.area, failedStep.snapshot);
    } catch (rbError) {
      rollbackErrors.push(rbError);
    }
  }

  for (const step of [...committedSteps].reverse()) {
    try {
      await restoreBackupAreaSnapshot(step.area, step.snapshot);
    } catch (rbError) {
      rollbackErrors.push(rbError);
    }
  }

  throw new ConfigBackupImportError(writeError, failedStep.areaName, rollbackErrors);
}
