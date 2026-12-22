import { permissionRevokeErrorMessage, revokeOrphanOriginViaBackground } from "../core/host-permissions.js";
import {
  resolveProviderPermissionOrigins,
  type ProviderEditorKind
} from "./provider-preset-policy.js";
import type { ProviderRowItem } from "@biliscript/reader/ui/provider-row";

import {
  createProviderTransactions as createTransactions,
  type ProviderTransactionFamily as Family,
  type ProviderTransactions
} from "@biliscript/reader/ui/provider-transaction";

export type { ProviderTransactions, UpsertProviderOptions, UpsertProviderResult, DeleteProviderResult } from "@biliscript/reader/ui/provider-transaction";

export interface ProviderTransactionFamily extends Family {
  loadProviders?(): Promise<ProviderRowItem[]>;
  optionalHostPermission: boolean;
}

export type ProviderFamilyTable = Partial<Record<ProviderEditorKind, ProviderTransactionFamily>>;

export interface ProviderTransactionsDeps {
  families: ProviderFamilyTable;
  requestOrigins(baseUrls: string[]): Promise<{ ok: boolean; error?: string }>;
  rerender?: (kind: ProviderEditorKind, providers: ProviderRowItem[]) => void;
  reportOriginRevokeFailure?: (message: string) => void;
}

export async function loadOriginSharingProviders(families: ProviderFamilyTable): Promise<ProviderRowItem[]> {
  const tasks: Array<Promise<ProviderRowItem[]>> = [];
  for (const family of Object.values(families)) {
    if (family && family.optionalHostPermission && typeof family.loadProviders === "function") {
      tasks.push(family.loadProviders());
    }
  }
  const lists = await Promise.all(tasks);
  return lists.flat();
}

export function createProviderTransactions(deps: ProviderTransactionsDeps): ProviderTransactions {
  return createTransactions({
    families: deps.families,
    ...(deps.rerender ? { rerender: deps.rerender } : {}),
    async prepareSave(kind, upsert) {
      if (!deps.families[kind]?.optionalHostPermission || (!upsert.baseUrl && !upsert.streamingUrl)) {
        return { ok: true };
      }
      return deps.requestOrigins(resolveProviderPermissionOrigins(kind, {
        baseUrl: upsert.baseUrl || "",
        ...(upsert.streamingUrl !== undefined ? { streamingUrl: upsert.streamingUrl } : {}),
        ...(upsert.model !== undefined ? { model: upsert.model } : {}),
        ...(upsert.presetId !== undefined ? { presetId: upsert.presetId } : {}),
        ...(upsert.type !== undefined ? { type: upsert.type } : {})
      }));
    },
    async prepareRemoval(kind, target) {
      if (!deps.families[kind]?.optionalHostPermission) return true;
      const providers = await loadOriginSharingProviders(deps.families);
      const { origins, revoked } = await revokeOrphanOriginViaBackground(target, providers);
      if (origins.length === 0 || revoked) return true;
      deps.reportOriginRevokeFailure?.(permissionRevokeErrorMessage(origins));
      return false;
    }
  });
}
