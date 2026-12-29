import { isRecord } from "../shared/record.js";
import { BILI_DM_VIEW_URL, type JsonTransport } from "./gateway-core.js";
import { fetchSubtitleBundle, resolveBiliSubtitleAccessBlocker, type ResolvedBiliTargetUnit } from "./video-api.js";

type InspectionTarget = Pick<ResolvedBiliTargetUnit, "isPreview" | "subtitleBundleParams"> & {
  meta: Pick<ResolvedBiliTargetUnit["meta"], "upowerBlocked">;
};

export async function inspectBiliSubtitles(
  unit: InspectionTarget, transport: JsonTransport, onRetry?: (error: unknown) => void
) {
  let anonymousLookup = false;
  let lastResponse: unknown;
  const bundle = await fetchSubtitleBundle(async (url, options) => {
    anonymousLookup = url.startsWith(`${BILI_DM_VIEW_URL}?`);
    lastResponse = undefined;
    lastResponse = await transport(url, options);
    return lastResponse;
  }, unit.subtitleBundleParams, onRetry).catch(() => null);
  const failed = !bundle || !isRecord(lastResponse) || lastResponse.code !== 0;
  const blocker = resolveBiliSubtitleAccessBlocker(unit.meta, bundle);
  const readable = !blocker || (anonymousLookup && blocker === "bili-login-required");
  const data = isRecord(lastResponse) ? lastResponse.data : null;
  const tracks = isRecord(data) && isRecord(data.subtitle) ? data.subtitle.subtitles : null;
  const empty = readable && !failed && Array.isArray(tracks) && tracks.length === 0;
  const asrEligible = !unit.isPreview && empty;
  return { bundle, failed, blocker, empty, asrEligible };
}
