import { describe, expect, it } from "vitest";
import { ASR_SUBTITLE_TRIGGER_LABEL, buildAsrSubtitleLabel } from "../../apps/extension/src/subtitle/labels.js";

describe("buildAsrSubtitleLabel：本扩展转写的来源串", () => {
  it("语言档位 zh/en 附中文/英文，紧凑触发器固定为「转写」", () => {
    expect(buildAsrSubtitleLabel("zh")).toBe("语音转写（中文）");
    expect(buildAsrSubtitleLabel("en")).toBe("语音转写（英文）");
    expect(ASR_SUBTITLE_TRIGGER_LABEL).toBe("转写");
  });

  it("auto/空值不附语言（宁缺勿猜）", () => {
    expect(buildAsrSubtitleLabel("auto")).toBe("语音转写");
    expect(buildAsrSubtitleLabel("")).toBe("语音转写");
    expect(buildAsrSubtitleLabel(undefined)).toBe("语音转写");
  });
});
