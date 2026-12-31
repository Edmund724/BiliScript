import { expect, test } from "vitest";
import { createProgressiveChunkMerger, mergeChunkResults } from "@biliscript/core/asr/pipeline";
import type { AsrChunkRecord } from "@biliscript/core/asr/protocol";

const records: AsrChunkRecord[] = Array.from({ length: 240 }, (_, index) => ({
  index,
  startSec: index * 30,
  durationSec: 30,
  result: {
    segments: Array.from({ length: 6 }, (_, line) => ({
      start: line * 5,
      end: line * 5 + 4,
      text: `第${index}节的第${line}个知识点。`
    }))
  }
}));
const arrivals = Array.from({ length: records.length / 2 }, (_, i) => [
  records[i * 2 + 1], records[i * 2]
]).flat();

function preview() {
  const merger = createProgressiveChunkMerger();
  for (const record of arrivals) merger.push(record);
  return merger.getSnapshot().mergedItems;
}

test("两小时录音，每两片倒序到达，比较两种字幕合并方式", async ({ bench }) => {
  const final = () => mergeChunkResults(arrivals);
  const items = final();
  expect(items).toHaveLength(1440);
  expect(items).toEqual(preview());
  await bench.compare(
    bench("逐片生成预览", preview),
    bench("终态合并一次", final),
    { time: 1000, iterations: 32, warmupTime: 250, warmupIterations: 5 }
  );
});
