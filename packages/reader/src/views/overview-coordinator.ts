import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import type { BiliOfficialSummary } from "@biliscript/core/bilibili/official-summary";
import type { OverviewAiSections } from "@biliscript/core/shared/overview-sections";
import type { DanmakuDigest, NoSubtitleReason, SubtitleFetchState } from "@biliscript/core/shared/video-dto";

export type ReaderOverviewPhase =
  | "idle"
  | "generating"
  | "ready"
  | "partial"
  | "error"
  | "empty"
  | "cancelled";

interface ReaderOverviewSnapshotBase<TNativeVideo> {
  readonly aiChapters: boolean;
  readonly officialSummary?: BiliOfficialSummary;
  readonly chapterDanmaku?: DanmakuDigest;
  readonly generatedFor: string;
  readonly autoGenerate?: boolean;
  readonly sections?: OverviewAiSections;
  readonly nativeVideo?: TNativeVideo;
  readonly nativeVideoFailed?: boolean;
}

export type ReaderOverviewSnapshot<TNativeVideo> =
  | (ReaderOverviewSnapshotBase<TNativeVideo> & {
      readonly phase: "idle";
      readonly analysis: null;
    })
  | (ReaderOverviewSnapshotBase<TNativeVideo> & {
      readonly phase: "empty";
      readonly analysis: null;
      readonly switchedFromNativeVideo?: boolean;
      readonly pendingManualOverview?: boolean;
      readonly subtitleFetchState?: SubtitleFetchState;
      readonly noSubtitleReason?: NoSubtitleReason;
    })
  | (ReaderOverviewSnapshotBase<TNativeVideo> & {
      readonly phase: "generating";
      readonly analysis: OverviewAnalysis | null;
      readonly preview?: OverviewAnalysis;
      readonly directory?: OverviewAnalysis["chapters"];
      readonly titlesOnly?: boolean;
      readonly progressText: string;
      readonly stripText: string;
    })
  | (ReaderOverviewSnapshotBase<TNativeVideo> & {
      readonly phase: "ready";
      readonly analysis: OverviewAnalysis;
    })
  | (ReaderOverviewSnapshotBase<TNativeVideo> & {
      readonly phase: "partial";
      readonly analysis: OverviewAnalysis;
    })
  | (ReaderOverviewSnapshotBase<TNativeVideo> & {
      readonly phase: "error";
      readonly analysis: OverviewAnalysis | null;
      readonly errorText: string;
      readonly nativeVideoFailed?: boolean;
      readonly permissionOrigin?: string;
      readonly grantingPermission?: boolean;
    })
  | (ReaderOverviewSnapshotBase<TNativeVideo> & {
      readonly phase: "cancelled";
      readonly analysis: OverviewAnalysis | null;
      readonly errorText: string;
    });

export function overviewResultPhase(analysis: OverviewAnalysis): "ready" | "partial" {
  return (Array.isArray(analysis.failedRanges) && analysis.failedRanges.length > 0) || analysis.summaryFailed
    ? "partial"
    : "ready";
}
