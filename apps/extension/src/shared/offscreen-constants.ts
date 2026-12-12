export { ASR_CONCURRENCY } from "@biliscript/core/asr/asr-provider-normalize";

export const OFFSCREEN_URL = "entry/offscreen.html" as const;

export const OFFSCREEN_CREATE_REASONS = ["BLOBS"] as const satisfies readonly chrome.offscreen.Reason[];
