import { SILICONFLOW_ASR_PRESET_ID } from "@biliscript/core/settings/presets";

export const SILICONFLOW_BILLING_CUTOFF_MS = Date.UTC(2026, 11, 13, 16, 0, 0);

export const SILICONFLOW_BILLING_CUTOFF_LABEL = "2026-12-14 00:00 (UTC+8)";

export const SILICONFLOW_BILLING_PRICE_LABEL = "¥0.000168/秒";

export const SILICONFLOW_PAID_BADGE_LABEL = "按量计费";

export const SILICONFLOW_PRE_BILLING_NOTICE_TEXT = `硅基流动 XingChenAGI 模型将于 ${SILICONFLOW_BILLING_CUTOFF_LABEL} 停止免费，按量计费 ${SILICONFLOW_BILLING_PRICE_LABEL}；届时将暂停自动转写以避免意外扣费。`;

export const SILICONFLOW_MANUAL_CONFIRM_TITLE = "确认使用硅基流动按量计费转写";

export const SILICONFLOW_MANUAL_CONFIRM_MESSAGE = `硅基流动 XingChenAGI 模型已于 ${SILICONFLOW_BILLING_CUTOFF_LABEL} 生效按量计费，单价 ${SILICONFLOW_BILLING_PRICE_LABEL}。继续转写将按实际音频时长从硅基流动账户扣费，且后续自动转写也将恢复，直到切换到其他平台。`;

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

export function isSiliconFlowAsrProvider(
  provider: SiliconFlowBillingProviderLike | null | undefined
): boolean {
  if (!provider) return false;
  return (
    provider.presetId === SILICONFLOW_ASR_PRESET_ID ||
    readHostname(provider.baseUrl) === SILICONFLOW_OFFICIAL_HOSTNAME
  );
}

export function isSiliconFlowXingChenBillingTarget(
  provider: SiliconFlowBillingProviderLike | null | undefined
): boolean {
  if (!isSiliconFlowAsrProvider(provider)) return false;
  const model = typeof provider?.model === "string" ? provider.model.trim().toLowerCase() : "";
  return Boolean(model) && SILICONFLOW_PAID_XINGCHEN_MODEL_SET.has(model);
}

export function getSiliconFlowBillingPhase(nowMs = Date.now()): SiliconFlowBillingPhase {
  return nowMs >= SILICONFLOW_BILLING_CUTOFF_MS ? "post-billing" : "pre-billing";
}

export function shouldShowSiliconFlowPreBillingNotice(
  provider: SiliconFlowBillingProviderLike | null | undefined,
  settings: SiliconFlowBillingSettingsLike | null | undefined,
  nowMs = Date.now()
): boolean {
  return (
    getSiliconFlowBillingPhase(nowMs) === "pre-billing" &&
    isSiliconFlowXingChenBillingTarget(provider) &&
    settings?.asrSiliconFlowPreBillingDismissed !== true
  );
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

export function shouldRequireSiliconFlowManualConfirm(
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
