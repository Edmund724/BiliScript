import { describe, expect, it } from "vitest";
import {
  DEDUP_EPSILON_SEC,
  dedupeFrameTargets,
  expandAndDedupeFrameTargets
} from "../../apps/extension/src/shared/video-frame-detail.js";

describe("video-frame-detail 历史帧目标规划与去重", () => {
  it("默认单帧收敛，显式 spanSeconds 展开 [t-s, t, t+s] 并按视频首尾夹紧", () => {
    expect(DEDUP_EPSILON_SEC).toBe(0.25);
    expect(expandAndDedupeFrameTargets({ times: [40] })).toEqual({
      targets: [{ anchorTime: 40, targetTime: 40 }],
      truncatedTargets: []
    });
    expect(expandAndDedupeFrameTargets({ times: [40], spanSeconds: 2 })).toEqual({
      targets: [
        { anchorTime: 40, targetTime: 38 },
        { anchorTime: 40, targetTime: 40 },
        { anchorTime: 40, targetTime: 42 }
      ],
      truncatedTargets: []
    });
    expect(expandAndDedupeFrameTargets({ times: [0.5, 9.5], spanSeconds: 2 }, 10)).toEqual({
      targets: [
        { anchorTime: 0.5, targetTime: 0 },
        { anchorTime: 0.5, targetTime: 0.5 },
        { anchorTime: 0.5, targetTime: 2.5 },
        { anchorTime: 9.5, targetTime: 7.5 },
        { anchorTime: 9.5, targetTime: 9.5 },
        { anchorTime: 9.5, targetTime: 10 }
      ],
      truncatedTargets: []
    });
  });

  it("0.25s 阈值内中心锚点优先去重，恰满 0.25s 间隔保留", () => {
    expect(expandAndDedupeFrameTargets({ times: [0], spanSeconds: 2 }, 120)).toEqual({
      targets: [
        { anchorTime: 0, targetTime: 0 },
        { anchorTime: 0, targetTime: 2 }
      ],
      truncatedTargets: []
    });
    expect(expandAndDedupeFrameTargets({ times: [0.1], spanSeconds: 2 }, 120)).toEqual({
      targets: [
        { anchorTime: 0.1, targetTime: 0.1 },
        { anchorTime: 0.1, targetTime: 2.1 }
      ],
      truncatedTargets: []
    });
    expect(expandAndDedupeFrameTargets({ times: [10, 12], spanSeconds: 2 }, 120)).toEqual({
      targets: [
        { anchorTime: 10, targetTime: 8 },
        { anchorTime: 10, targetTime: 10 },
        { anchorTime: 12, targetTime: 12 },
        { anchorTime: 12, targetTime: 14 }
      ],
      truncatedTargets: []
    });
    expect(expandAndDedupeFrameTargets({ times: [10, 10.24, 10.25] })).toEqual({
      targets: [
        { anchorTime: 10, targetTime: 10 },
        { anchorTime: 10.25, targetTime: 10.25 }
      ],
      truncatedTargets: []
    });
    expect(
      dedupeFrameTargets([
        { anchorTime: 40.1, targetTime: 40, isCenter: false },
        { anchorTime: 40.1, targetTime: 40.1, isCenter: true },
        { anchorTime: 40.1, targetTime: 41, isCenter: false }
      ])
    ).toEqual([
      { anchorTime: 40.1, targetTime: 40.1 },
      { anchorTime: 40.1, targetTime: 41 }
    ]);
  });

  it("按升序去重后执行 maxFrames 软裁剪并返回 truncatedTargets", () => {
    expect(expandAndDedupeFrameTargets({ times: [90, 15, 45, 120], maxFrames: 2 })).toEqual({
      targets: [
        { anchorTime: 15, targetTime: 15 },
        { anchorTime: 45, targetTime: 45 }
      ],
      truncatedTargets: [
        { anchorTime: 90, targetTime: 90 },
        { anchorTime: 120, targetTime: 120 }
      ]
    });
    expect(expandAndDedupeFrameTargets({ times: [15, 45], maxFrames: 0 })).toEqual({
      targets: [],
      truncatedTargets: [
        { anchorTime: 15, targetTime: 15 },
        { anchorTime: 45, targetTime: 45 }
      ]
    });
    expect(expandAndDedupeFrameTargets({ times: [15, 45], maxFrames: 1.9 })).toEqual({
      targets: [{ anchorTime: 15, targetTime: 15 }],
      truncatedTargets: [{ anchorTime: 45, targetTime: 45 }]
    });
  });

  it("拒绝空时间点、负值/非有限参数与超出视频时长的锚点", () => {
    expect(() => expandAndDedupeFrameTargets({ times: [] })).toThrow("目标时间点列表不能为空");
    expect(() => expandAndDedupeFrameTargets({ times: [-1] })).toThrow("大于或等于 0 的有限秒数");
    expect(() => expandAndDedupeFrameTargets({ times: [Number.NaN] })).toThrow("大于或等于 0 的有限秒数");
    expect(() => expandAndDedupeFrameTargets({ times: [10], spanSeconds: -1 })).toThrow("邻域跨度");
    expect(() => expandAndDedupeFrameTargets({ times: [10], maxFrames: -1 })).toThrow("最大帧数上限");
    expect(() => expandAndDedupeFrameTargets({ times: [10, 130] }, 120)).toThrow(
      "目标时间点 130 秒超出视频时长 120.0 秒"
    );
  });
});
