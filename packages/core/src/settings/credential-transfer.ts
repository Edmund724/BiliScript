import { decodeTencentCredentials } from "../asr/tencent-credentials.js";

export function isTransferText(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value);
}

export function transferSecrets(apiKey: string): string[] {
  if (!apiKey.startsWith("{")) return apiKey ? [apiKey] : [];
  const { secretId, secretKey, appId } = decodeTencentCredentials(apiKey);
  return [apiKey, secretId, secretKey, appId ?? ""].filter(Boolean);
}

interface TransferMetadata {
  id: string;
  name: string;
  baseUrl: string;
  presetId?: string;
  type?: string;
  protocol?: string;
  model?: string;
  models?: readonly string[];
}

export function isSafeTransferMetadata(row: TransferMetadata, secrets: readonly string[]): boolean {
  const fields = [row.id, row.name, row.presetId, row.type, row.protocol, ...row.models ?? []];
  if (row.baseUrl) fields.push(row.baseUrl);
  if (row.model) fields.push(row.model);
  return fields.every(value => value === undefined ||
    (isTransferText(value) && !secrets.some(secret => value.includes(secret))));
}
