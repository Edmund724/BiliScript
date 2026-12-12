export interface TencentCredentials {
  secretId: string;
  secretKey: string;
  appId?: string;
}

export interface TencentCredentialsDraft {
  secretId?: string | null;
  secretKey?: string | null;
  appId?: string | null;
}

function normalizeCredentialField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function encodeTencentCredentials(credentials: TencentCredentials): string {
  const secretId = normalizeCredentialField(credentials.secretId);
  const secretKey = normalizeCredentialField(credentials.secretKey);
  const appId = normalizeCredentialField(credentials.appId);
  if (!secretId && !secretKey && !appId) {
    return "";
  }
  return appId
    ? JSON.stringify({ secretId, secretKey, appId })
    : JSON.stringify({ secretId, secretKey });
}

export function encodeTencentCredentialsDraft(draft: TencentCredentialsDraft): string {
  const secretId = normalizeCredentialField(draft.secretId);
  const secretKey = normalizeCredentialField(draft.secretKey);
  const hasAppId = "appId" in draft && draft.appId !== undefined;
  const appId = hasAppId ? normalizeCredentialField(draft.appId) : "";
  if (!secretId && !secretKey && !hasAppId) {
    return "";
  }
  if (hasAppId) {
    return JSON.stringify({ secretId, secretKey, appId });
  }
  return JSON.stringify({ secretId, secretKey });
}

interface ParsedTencentCredentialsDraft {
  secretId: string;
  secretKey: string;
  hasAppId: boolean;
  appId: string;
}

function parseTencentCredentialsDraft(
  draft: TencentCredentialsDraft | string | null | undefined
): ParsedTencentCredentialsDraft {
  if (typeof draft === "string") {
    const text = draft.trim();
    if (!text) {
      return { secretId: "", secretKey: "", hasAppId: false, appId: "" };
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const secretId = "secretId" in parsed ? normalizeCredentialField(parsed.secretId) : "";
        const secretKey = "secretKey" in parsed ? normalizeCredentialField(parsed.secretKey) : "";
        const hasAppId = "appId" in parsed && parsed.appId !== undefined;
        const appId =
          "appId" in parsed && parsed.appId !== undefined
            ? normalizeCredentialField(parsed.appId)
            : "";
        return { secretId, secretKey, hasAppId, appId };
      }
    } catch {
    }
    return { secretId: "", secretKey: "", hasAppId: false, appId: "" };
  }
  if (!draft || typeof draft !== "object") {
    return { secretId: "", secretKey: "", hasAppId: false, appId: "" };
  }
  const hasAppId = "appId" in draft && draft.appId !== undefined;
  return {
    secretId: normalizeCredentialField(draft.secretId),
    secretKey: normalizeCredentialField(draft.secretKey),
    hasAppId,
    appId: hasAppId ? normalizeCredentialField(draft.appId) : ""
  };
}

export function decodeTencentCredentials(raw: string | null | undefined): TencentCredentials {
  const parsed = parseTencentCredentialsDraft(raw);
  return parsed.appId
    ? { secretId: parsed.secretId, secretKey: parsed.secretKey, appId: parsed.appId }
    : { secretId: parsed.secretId, secretKey: parsed.secretKey };
}

export function hasValidTencentCredentials(raw: string | null | undefined): boolean {
  const { secretId, secretKey } = decodeTencentCredentials(raw);
  return Boolean(secretId && secretKey);
}

export function areTencentCredentialsEqual(
  leftRaw: string | null | undefined,
  rightRaw: string | null | undefined
): boolean {
  const left = decodeTencentCredentials(leftRaw);
  const right = decodeTencentCredentials(rightRaw);
  return (
    left.secretId === right.secretId &&
    left.secretKey === right.secretKey &&
    (left.appId ?? "") === (right.appId ?? "")
  );
}

export function mergeTencentCredentials(
  draft: TencentCredentialsDraft | string | null | undefined,
  savedRaw: string | null | undefined
): string {
  const saved = decodeTencentCredentials(savedRaw);
  const parsedDraft = parseTencentCredentialsDraft(draft);
  const secretId = parsedDraft.secretId || saved.secretId;
  const secretKey = parsedDraft.secretKey || saved.secretKey;
  const appId = parsedDraft.hasAppId ? parsedDraft.appId : (saved.appId ?? "");
  return encodeTencentCredentials(
    appId ? { secretId, secretKey, appId } : { secretId, secretKey }
  );
}
