import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import { formatClock } from "@biliscript/core/shared/clock-text";

export function formatDisplayedOverview(value: OverviewAnalysis | undefined): string {
  if (!value) return "";
  const chapters = value.chapters.map(({ from, title, summary }, index) =>
    [`第${index + 1}段`, formatClock(from, { hours: "auto" }), title, summary].filter(Boolean).join(" ")
  );
  const content = [value.summary, ...chapters].filter(Boolean).join("\n");
  if (!content) return "";
  return "<video_overview>\n" + content.replaceAll("<", "&lt;") + "\n</video_overview>";
}
