export type PlayurlRestrictionReason = "vip-or-paid-required" | "preview-only" | "region-limited";

export type PlayurlRestrictedNoSubtitleReason =
  | "bili-vip-required"
  | "bili-preview-only"
  | "bili-region-limited";

export function noSubtitleReasonFromPlayurlRestriction(
  reason: PlayurlRestrictionReason
): PlayurlRestrictedNoSubtitleReason {
  switch (reason) {
    case "vip-or-paid-required":
      return "bili-vip-required";
    case "preview-only":
      return "bili-preview-only";
    case "region-limited":
      return "bili-region-limited";
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

export class PlayurlRestrictedError extends Error {
  readonly reason: PlayurlRestrictionReason;
  readonly noSubtitleReason: PlayurlRestrictedNoSubtitleReason;

  constructor(reason: PlayurlRestrictionReason, message: string) {
    super(message);
    this.name = "PlayurlRestrictedError";
    this.reason = reason;
    this.noSubtitleReason = noSubtitleReasonFromPlayurlRestriction(reason);
  }
}

export function isPlayurlRestrictedError(error: unknown): error is PlayurlRestrictedError {
  return (
    error instanceof PlayurlRestrictedError ||
    (typeof error === "object" &&
      error !== null &&
      "name" in error &&
      error.name === "PlayurlRestrictedError" &&
      "reason" in error &&
      (error.reason === "vip-or-paid-required" ||
        error.reason === "preview-only" ||
        error.reason === "region-limited"))
  );
}
