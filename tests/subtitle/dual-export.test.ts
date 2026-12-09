import { beforeEach, describe, expect, it } from "vitest";
import { resetModuleState } from "../setup.js";
import { DEFAULT_SETTINGS } from "../../extension/core/defaults.js";

const MAIN = [
  { from: 0, to: 10, content: "第一句话" },
  { from: 10, to: 30, content: "第二句话" }
];

const SECONDARY_MERGED = [{ from: 0, to: 30, content: "English merged" }];

const OFF_TXT = "0:00 第一句话\n0:10 第二句话";
const OFF_SRT = "1\n00:00:00,000 --> 00:00:10,000\n第一句话\n\n2\n00:00:10,000 --> 00:00:30,000\n第二句话";

let state: (typeof import("../../extension/core/state.js"))["state"];
let clipState: (typeof import("../../extension/core/state.js"))["clipState"];
let core: typeof import("../../extension/subtitle/core.js");

function seed(main: typeof MAIN, secondary: typeof SECONDARY_MERGED | null, bilingual: boolean) {
  state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: bilingual });
  clipState.setSubtitleBody(main as never);
  clipState.clearSecondarySubtitle();
  if (secondary) {
    clipState.applySecondarySubtitle({
      id: "sub-en",
      url: "https://sub/en.json",
      body: secondary as never
    });
  }
}

async function bootstrap() {
  const stateModule = await import("../../extension/core/state.js");
  state = stateModule.state;
  clipState = stateModule.clipState;
  core = await import("../../extension/subtitle/core.js");
}

beforeEach(async () => {
  resetModuleState();
  await bootstrap();
});

describe("派生内容的失效（R4：指纹认副轨 body 引用）", () => {
  it("副轨 body 到站后重算：先消费过的单轨缓存不再让导出停在单轨", () => {
    seed(MAIN, null, true);
    core.ensureDerivedContent();
    expect(state.clip.txt).toBe(OFF_TXT);

    clipState.applySecondarySubtitle({
      id: "sub-en",
      url: "https://sub/en.json",
      body: SECONDARY_MERGED as never
    });
    core.ensureDerivedContent();

    expect(state.clip.txt).toContain("English merged");
    expect(state.clip.srt).toContain("English merged");
  });

  it("开关切换后重算（settings 引用早已在指纹里）", () => {
    seed(MAIN, SECONDARY_MERGED, false);
    core.ensureDerivedContent();
    expect(state.clip.txt).toBe(OFF_TXT);

    state.setSettings({ ...state.settings, bilingualSubtitles: true });
    core.ensureDerivedContent();

    expect(state.clip.txt).toContain("English merged");
  });

  it("清空副轨后重算：回到单轨逐字相同", () => {
    seed(MAIN, SECONDARY_MERGED, true);
    core.ensureDerivedContent();
    expect(state.clip.txt).toContain("English merged");

    clipState.clearSecondarySubtitle();
    core.ensureDerivedContent();

    expect(state.clip.txt).toBe(OFF_TXT);
    expect(state.clip.srt).toBe(OFF_SRT);
  });
});
