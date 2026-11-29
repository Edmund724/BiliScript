export const OFFSCREEN_URL = "entry/offscreen.html" as const;

export const OFFSCREEN_CREATE_REASONS = ["BLOBS"] as const satisfies readonly chrome.offscreen.Reason[];

export const ASR_CONCURRENCY = 10 as const;
