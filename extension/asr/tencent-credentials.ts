export interface TencentCredentials {
  secretId: string;
  secretKey: string;
}

export interface TencentCredentialsDraft {
  secretId?: string | null;
  secretKey?: string | null;
}

export function encodeTencentCredentials(credentials: TencentCredentials): string {
  const secretId = String(credentials.secretId || "").trim();
  const secretKey = String(credentials.secretKey || "").trim();
  if (!secretId && !secretKey) {
    return "";
  }
  return JSON.stringify({ secretId, secretKey });
}

export function decodeTencentCredentials(raw: string | null | undefined): TencentCredentials {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) {
    return { secretId: "", secretKey: "" };
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const secretId =
        "secretId" in parsed && typeof parsed.secretId === "string" ? parsed.secretId.trim() : "";
      const secretKey =
        "secretKey" in parsed && typeof parsed.secretKey === "string" ? parsed.secretKey.trim() : "";
      return { secretId, secretKey };
    }
  } catch {
  }
  return { secretId: "", secretKey: "" };
}

export function hasValidTencentCredentials(raw: string | null | undefined): boolean {
  const { secretId, secretKey } = decodeTencentCredentials(raw);
  return Boolean(secretId && secretKey);
}

export function mergeTencentCredentials(
  draft: TencentCredentialsDraft | string | null | undefined,
  savedRaw: string | null | undefined
): string {
  const saved = decodeTencentCredentials(savedRaw);
  const parsedDraft: TencentCredentials =
    typeof draft === "string"
      ? decodeTencentCredentials(draft)
      : {
          secretId: typeof draft?.secretId === "string" ? draft.secretId.trim() : "",
          secretKey: typeof draft?.secretKey === "string" ? draft.secretKey.trim() : ""
        };
  const secretId = parsedDraft.secretId || saved.secretId;
  const secretKey = parsedDraft.secretKey || saved.secretKey;
  return encodeTencentCredentials({ secretId, secretKey });
}
