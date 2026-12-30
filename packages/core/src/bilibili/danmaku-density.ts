import { MAX_DANMAKU_EXCERPTS, MAX_DANMAKU_HOTSPOTS } from "../shared/danmaku-digest.js";
import { computeDanmakuSignalWeight } from "../shared/contact-sheet.js";
import type { DanmakuDigestItem, DanmakuHotspot } from "../shared/video-dto.js";

interface DensityBucket {
  startSec: number;
  endSec: number;
  count: number;
  textSupport: number;
  senderSupport: number;
  signalWeightSum: number;
}

export interface DanmakuDensityOptions {
  signalBoost?: boolean;
}

function cappedContribution(counts: Map<string, number>, key: string): number {
  if (!key) return 1;
  const count = counts.get(key) ?? 0;
  if (count >= 2) return 0;
  counts.set(key, count + 1);
  return 1;
}

export interface DanmakuCoverage {
  durationSec: number;
  segmentSec: number;
  segments: ReadonlySet<number>;
}

export function createDanmakuDensity(
  coverage: DanmakuCoverage,
  rawCount: number,
  options: DanmakuDensityOptions = {}
) {
  const signalBoost = options.signalBoost === true;
  const { durationSec, segmentSec, segments } = coverage;
  let coveredSec = 0;
  for (const index of segments) {
    coveredSec += Math.max(0, Math.min(segmentSec, durationSec - (index - 1) * segmentSec));
  }
  const nominal = durationSec <= 120 ? 5 : durationSec <= 900 ? 10 : 30;
  const width = rawCount < coveredSec / nominal ? nominal * 2 : nominal;
  const buckets = new Map<number, DensityBucket>();
  const texts = new Map<string, number>();
  const senders = new Map<string, number>();
  let total = 0;

  function record(timeSec: number, content: string, sender: string) {
    if (timeSec < 0 || timeSec >= durationSec || !segments.has(Math.floor(timeSec / segmentSec) + 1)) return;
    const startSec = Math.floor(timeSec / width) * width;
    let bucket = buckets.get(startSec);
    if (!bucket) {
      texts.clear();
      senders.clear();
      bucket = {
        startSec,
        endSec: Math.min(startSec + width, durationSec),
        count: 0,
        textSupport: 0,
        senderSupport: 0,
        signalWeightSum: 0
      };
      buckets.set(startSec, bucket);
    }
    total++;
    bucket.count++;
    bucket.textSupport += cappedContribution(texts, content);
    bucket.senderSupport += cappedContribution(senders, sender);
    bucket.signalWeightSum += signalBoost ? computeDanmakuSignalWeight(content) : 1;
  }

  function select(featured: DanmakuDigestItem[], viewers: DanmakuDigestItem[]): DanmakuHotspot[] {
    if (total < 8 || coveredSec < width * 3) return [];
    const peaks: (DensityBucket & { score: number })[] = [];
    for (const bucket of buckets.values()) {
      const { startSec, endSec, count, textSupport, senderSupport, signalWeightSum } = bucket;
      if (count < 8) continue;
      const support = Math.min(textSupport, senderSupport);
      const expected = total * (endSec - startSec) / coveredSec;
      const before = buckets.get(startSec - width)?.count ?? 0;
      const after = buckets.get(startSec + width)?.count ?? 0;
      const baseline = Math.max(expected, Math.min(before, after) * 0.75);
      if (count < baseline + 3 * Math.sqrt(baseline) || support < Math.max(5, expected * 0.75)) continue;
      const signalMultiplier = signalBoost ? signalWeightSum / count : 1;
      const score = ((count - baseline) * support / count) * signalMultiplier;
      const previous = peaks.at(-1);
      if (previous && previous.endSec === startSec) {
        previous.endSec = endSec;
        previous.count += count;
        previous.textSupport += textSupport;
        previous.senderSupport += senderSupport;
        previous.signalWeightSum += signalWeightSum;
        previous.score = Math.max(previous.score, score);
      } else {
        peaks.push({ ...bucket, score });
      }
    }
    return peaks.sort((a, b) => b.score - a.score).slice(0, MAX_DANMAKU_HOTSPOTS)
      .sort((a, b) => a.startSec - b.startSec)
      .map(({ startSec, endSec, count, textSupport, senderSupport }) => {
        const inside = (item: DanmakuDigestItem) => item.timeSec >= startSec && item.timeSec < endSec;
        const examples = featured.filter(inside)
          .sort((a, b) => (b.likes ?? 0) - (a.likes ?? 0))
          .slice(0, MAX_DANMAKU_EXCERPTS)
          .map(({ timeSec, content }) => ({ timeSec, content }));
        if (!examples.length) {
          const fallback = viewers.find(inside);
          if (fallback) examples.push({ timeSec: fallback.timeSec, content: fallback.content });
        }
        return { startSec, endSec, count, repetitive: Math.min(textSupport, senderSupport) < count * 0.7, examples };
      });
  }
  return { record, select };
}
