import { hasHostPermissionViaBackground, requestProviderOriginsViaBackground } from "../core/host-permissions.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import type { SearchChainCandidate } from "../shared/messaging-protocol.js";

async function resolveCurrentSearchChain(): Promise<SearchChainCandidate[]> {
  try {
    const response = await sendRuntimeMessage({ type: "resolve-search-provider" });
    if (!response?.ok || !Array.isArray(response.chain)) {
      return [];
    }
    return response.chain;
  } catch {
    return [];
  }
}

export type EnsureSearchChainHostPermissionsResult =
  | { ok: true; requestedUrls: string[] }
  | { ok: false; requestedUrls: string[]; error?: string };

export async function ensureSearchChainHostPermissions(
  chain?: readonly SearchChainCandidate[]
): Promise<EnsureSearchChainHostPermissionsResult> {
  const candidates = chain ? [...chain] : await resolveCurrentSearchChain();
  const baseUrls: string[] = [];
  for (const candidate of candidates) {
    const url = String(candidate?.provider?.baseUrl || "").trim();
    if (url && !baseUrls.includes(url)) {
      baseUrls.push(url);
    }
  }
  if (baseUrls.length === 0) {
    return { ok: true, requestedUrls: [] };
  }
  const missingUrls: string[] = [];
  for (const url of baseUrls) {
    const granted = await hasHostPermissionViaBackground(url).catch(() => false);
    if (!granted) {
      missingUrls.push(url);
    }
  }
  if (missingUrls.length === 0) {
    return { ok: true, requestedUrls: [] };
  }
  try {
    const result = await requestProviderOriginsViaBackground(missingUrls);
    return result.ok
      ? { ok: true, requestedUrls: missingUrls }
      : { ok: false, requestedUrls: missingUrls, ...(result.error ? { error: result.error } : {}) };
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
          ? error.message
          : "";
    return {
      ok: false,
      requestedUrls: missingUrls,
      error: message || String(error)
    };
  }
}
