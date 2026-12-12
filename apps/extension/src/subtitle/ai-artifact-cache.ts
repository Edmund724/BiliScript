import type { AiArtifactFamily } from "./idb-store.js";
import {
  createAiArtifactFamilyWithStore,
  loadAiArtifactsBatchWithStore,
  type AiArtifactBatchSpec,
  type AiArtifactFamilyClient,
  type AiArtifactKeyFields,
  type AiArtifactPrefixEntry,
  type AiArtifactTargetMeta
} from "./ai-artifact-core.js";
import {
  resolveActiveSubtitleStore,
  resolveDirectSubtitleStore
} from "./store-client.js";

export type {
  AiArtifactBatchSpec,
  AiArtifactFamilyClient,
  AiArtifactKeyFields,
  AiArtifactPrefixEntry,
  AiArtifactTargetMeta
};

export interface AiArtifactFamilyOptions<TValue> {
  family: AiArtifactFamily;
  payloadField: string;
  toSourceKey: (subtitleId: unknown, subtitleUrl: unknown, lang: unknown) => string;
  validate: (value: unknown) => value is TValue;
  logFailure?: (info: { key: string; error: unknown }) => void;
  directStore?: boolean;
}

export async function loadAiArtifactsBatch(
  specs: readonly AiArtifactBatchSpec[],
  options: { directStore?: boolean } = {}
): Promise<Array<unknown | null>> {
  const store = options.directStore ? resolveDirectSubtitleStore() : resolveActiveSubtitleStore();
  return loadAiArtifactsBatchWithStore(specs, store);
}

export function createAiArtifactFamily<TValue>(
  options: AiArtifactFamilyOptions<TValue>
): AiArtifactFamilyClient<TValue> {
  const { directStore = false, ...rest } = options;
  return createAiArtifactFamilyWithStore({
    ...rest,
    getStore: directStore ? resolveDirectSubtitleStore : resolveActiveSubtitleStore
  });
}
