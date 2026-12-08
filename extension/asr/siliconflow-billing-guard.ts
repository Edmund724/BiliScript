import { SILICONFLOW_ASR_PRESET_ID } from "../core/presets.js";

export const SILICONFLOW_BILLING_CUTOFF_MS = Date.UTC(2026, 11, 13, 16, 0, 0);

export const SILICONFLOW_PAID_XINGCHEN_MODELS = [
  "XingChenAGI/XingChenASR-V3.2",
  "XingChenAGI/XingChenGSR-V1.0",
  "XingChenAGI/XingChenASR-V3.2-Ultra",
  "XingChenAGI/XingChenASR-Diarize-V3.0"
] as const;

const SILICONFLOW_PAID_XINGCHEN_MODEL_SET: ReadonlySet<string> = new Set(
  SILICONFLOW_PAID_XINGCHEN_MODELS.map((model) => model.toLowerCase())
);

const SILICONFLOW_OFFICIAL_HOSTNAME = "api.siliconflow.cn";

export type SiliconFlowBillingPhase = "pre-billing" | "post-billing";

export interface SiliconFlowBillingProviderLike {
  presetId?: unknown;
  baseUrl?: unknown;
  model?: unknown;
}

export interface SiliconFlowBillingSettingsLike {
  asrSiliconFlowPreBillingDismissed?: boolean;
  asrSiliconFlowPaidConfirmed?: boolean;
}

function readHostname(baseUrl: unknown): string {
  if (typeof baseUrl !== "string") return "";
  const trimmed = baseUrl.trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function isSiliconFlowXingChenBillingTarget(
  provider: SiliconFlowBillingProviderLike | null | undefined
): boolean {
  if (!provider) return false;
  const isSiliconFlow =
    provider.presetId === SILICONFLOW_ASR_PRESET_ID ||
    readHostname(provider.baseUrl) === SILICONFLOW_OFFICIAL_HOSTNAME;
  if (!isSiliconFlow) return false;
  const model = typeof provider.model === "string" ? provider.model.trim().toLowerCase() : "";
  return Boolean(model) && SILICONFLOW_PAID_XINGCHEN_MODEL_SET.has(model);
}

export function getSiliconFlowBillingPhase(nowMs = Date.now()): SiliconFlowBillingPhase {
  return nowMs >= SILICONFLOW_BILLING_CUTOFF_MS ? "post-billing" : "pre-billing";
}

export function shouldBlockSiliconFlowAutoFallback(
  provider: SiliconFlowBillingProviderLike | null | undefined,
  settings: SiliconFlowBillingSettingsLike | null | undefined,
  nowMs = Date.now()
): boolean {
  return (
    getSiliconFlowBillingPhase(nowMs) === "post-billing" &&
    isSiliconFlowXingChenBillingTarget(provider) &&
    settings?.asrSiliconFlowPaidConfirmed !== true
  );
}
