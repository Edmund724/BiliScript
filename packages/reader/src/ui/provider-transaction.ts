import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import type { ProviderEditorKind } from "./provider-preset-policy.js";
import type { ProviderRowItem } from "./provider-row.js";

export interface ProviderTransactionFamily {
  list(): Promise<{ ok?: boolean; providers?: ProviderRowItem[]; error?: string }>;
  save(providers: ProviderRowItem[]): Promise<{ ok?: boolean; providers?: ProviderRowItem[]; error?: string }>;
  remove?(providerId: string): Promise<{ ok?: boolean; providers?: ProviderRowItem[]; error?: string }>;
  generateId(): string;
}

export type ProviderFamilyTable = Partial<Record<ProviderEditorKind, ProviderTransactionFamily>>;

export interface UpsertProviderOptions {
  matchExisting?: (
    list: readonly ProviderRowItem[],
    upsert: ProviderRowItem
  ) => ProviderRowItem | null | undefined;
  buildUpsert?: (
    existing: ProviderRowItem | null,
    providerId: string
  ) => { ok: true; upsert: ProviderRowItem } | { ok: false; error: string };
}

export type UpsertProviderResult =
  | {
      ok: true;
      providerId: string;
      providers: ProviderRowItem[];
      error?: undefined;
      permissionDenied?: undefined;
    }
  | {
      ok: false;
      error?: string;
      permissionDenied?: boolean;
      providerId?: undefined;
      providers?: undefined;
    };

export interface ProviderTransactionsDeps {
  families: ProviderFamilyTable;
  prepareSave?: (kind: ProviderEditorKind, upsert: ProviderRowItem) => Promise<{ ok: boolean; error?: string }>;
  prepareRemoval?: (kind: ProviderEditorKind, target: { id: string; baseUrl: string }) => Promise<boolean>;
  rerender?: (kind: ProviderEditorKind, providers: ProviderRowItem[]) => void;
}

export type DeleteProviderResult =
  | { ok: true; rerendered: boolean; originRevokeFailed: boolean }
  | { ok: false; error?: string };

export interface ProviderTransactions {
  upsertProvider(
    kind: ProviderEditorKind,
    upsert: ProviderRowItem,
    options?: UpsertProviderOptions
  ): Promise<UpsertProviderResult>;
  deleteProvider(
    kind: ProviderEditorKind,
    target: { id: string; baseUrl: string }
  ): Promise<DeleteProviderResult>;
}

export function createProviderTransactions(deps: ProviderTransactionsDeps): ProviderTransactions {
  async function upsertProvider(
    kind: ProviderEditorKind,
    upsert: ProviderRowItem,
    options?: UpsertProviderOptions
  ): Promise<UpsertProviderResult> {
    const family = deps.families[kind];
    if (!family) {
      return { ok: false, error: `不支持的平台类型：${kind}` };
    }
    if (deps.prepareSave) {
      const permission = await deps.prepareSave(kind, upsert);
      if (!permission.ok) {
        return {
          ok: false,
          ...(permission.error !== undefined ? { error: permission.error } : {}),
          permissionDenied: true
        };
      }
    }
    try {
      const listResp = await family.list();
      const list: ProviderRowItem[] = listResp?.ok && Array.isArray(listResp.providers) ? listResp.providers : [];
      const upsertId = String(upsert.id || "");
      const matchedById = upsertId
        ? list.find((provider) => String(provider?.id || "") === upsertId)
        : undefined;
      const existing = matchedById ?? options?.matchExisting?.(list, upsert) ?? null;
      const providerId = String(existing?.id || "") || upsertId || family.generateId();

      let patch = upsert;
      if (options?.buildUpsert) {
        const built = options.buildUpsert(existing, providerId);
        if (!built.ok) {
          return { ok: false, error: built.error };
        }
        patch = built.upsert;
      }

      const merged: ProviderRowItem = existing
        ? { ...existing, ...patch, id: providerId }
        : { ...patch, id: providerId };
      const next = existing
        ? list.map((provider) => (String(provider?.id || "") === providerId ? merged : provider))
        : [...list, merged];
      const saveResp = await family.save(next);
      if (!saveResp?.ok) {
        return { ok: false, error: saveResp?.error || "保存失败" };
      }
      const providers = saveResp.providers || [];
      deps.rerender?.(kind, providers);
      return { ok: true, providerId, providers };
    } catch (error) {
      return { ok: false, error: readErrorMessage(error, "保存失败") };
    }
  }

  async function deleteProvider(
    kind: ProviderEditorKind,
    target: { id: string; baseUrl: string }
  ): Promise<DeleteProviderResult> {
    const family = deps.families[kind];
    if (!family || typeof family.remove !== "function") {
      return { ok: false, error: "删除失败" };
    }
    try {
      const originRevokeFailed = deps.prepareRemoval ? !(await deps.prepareRemoval(kind, target)) : false;
      const resp = await family.remove(target.id);
      if (!resp?.ok) {
        return { ok: false, error: resp?.error || "删除失败" };
      }
      const providers = Array.isArray(resp.providers) ? resp.providers : null;
      if (providers) {
        deps.rerender?.(kind, providers);
      }
      return { ok: true, rerendered: providers !== null, originRevokeFailed };
    } catch (error) {
      return { ok: false, error: readErrorMessage(error, "删除失败") };
    }
  }

  return { upsertProvider, deleteProvider };
}
