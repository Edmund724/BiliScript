import type { JsonTransport } from "./gateway-core.js";
import { fetchSubtitleBundle, resolveBiliSubtitleAccessBlocker, type ResolvedBiliTargetUnit, type SubtitleBundleResult } from "./video-api.js";

type InspectionTarget = Pick<ResolvedBiliTargetUnit, "isPreview" | "subtitleBundleParams"> & {
  meta: Pick<ResolvedBiliTargetUnit["meta"], "upowerBlocked">;
};

export function resolveBiliSubtitleAvailability(unit: InspectionTarget, bundle: SubtitleBundleResult | null) {
  const failed = !bundle || bundle.absence === "anonymous-failed";
  const blocker = resolveBiliSubtitleAccessBlocker(unit.meta, bundle);
  const empty = (!blocker && bundle?.absence === "empty") ||
    (blocker === "bili-login-required" && bundle?.absence === "anonymous-empty");
  const asrEligible = !unit.isPreview && empty;
  return { bundle, failed, blocker, empty, asrEligible };
}

export async function inspectBiliSubtitles(
  unit: InspectionTarget, transport: JsonTransport, onRetry?: (error: unknown) => void
) {
  const bundle = await fetchSubtitleBundle(transport, unit.subtitleBundleParams, onRetry).catch(() => null);
  return resolveBiliSubtitleAvailability(unit, bundle);
}
