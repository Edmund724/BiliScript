// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { DEFAULT_SETTINGS, type Settings } from "../../apps/extension/src/core/defaults.js";

const MAIN = [
  { from: 0, to: 10, content: "第一句话" },
  { from: 10, to: 30, content: "第二句话" }
];

const SECONDARY_MERGED = [{ from: 0, to: 30, content: "English merged" }];

const OFF_TXT = "0:00 第一句话\n0:10 第二句话";
const OFF_SRT = "1\n00:00:00,000 --> 00:00:10,000\n第一句话\n\n2\n00:00:10,000 --> 00:00:30,000\n第二句话";

let state: (typeof import("../../apps/extension/src/core/state.js"))["state"];
let clipState: (typeof import("../../apps/extension/src/core/state.js"))["clipState"];
let core: typeof import("../../apps/extension/src/subtitle/core.js");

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
  const stateModule = await import("../../apps/extension/src/core/state.js");
  state = stateModule.state;
  clipState = stateModule.clipState;
  core = await import("../../apps/extension/src/subtitle/core.js");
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

describe("显式单/双语字幕下载格式与复制字幕行为", () => {
  const RAW_MANUAL = [
    { from: 0, to: 1.5, content: "Hello everyone" },
    { from: 1.5, to: 3, content: "welcome back." },
    { from: 10, to: 14, content: "Second sentence." }
  ];

  let activeSettings: Settings;
  let capturedDownloads: Array<{ filename: string; content: string }>;
  let notices: string[];
  let unsubscribeNotice: (() => void) | null = null;
  let clipboardText = "";

  async function runDownload(format?: string) {
    const { downloadSubtitle } = await import("../../apps/extension/src/subtitle/ui.js");
    return downloadSubtitle(format !== undefined ? { format } : undefined);
  }

  async function runCopy() {
    const { copySubtitleTranscript } = await import("../../apps/extension/src/subtitle/ui.js");
    return copySubtitleTranscript();
  }

  beforeEach(async () => {
    activeSettings = {
      ...DEFAULT_SETTINGS,
      includeDateInFilename: false,
      subtitleSegmentationStrategy: "rule"
    };
    capturedDownloads = [];
    notices = [];
    clipboardText = "";

    const readerBus = await import("../../apps/extension/src/reader/reader-bus.js");
    unsubscribeNotice = readerBus.subscribeReaderPresenter((event) => {
      if (event.kind === "notice" && typeof event.text === "string") {
        notices.push(event.text);
      }
    });

    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage: vi.fn((msg: { type: string }, callback?: (res: unknown) => void) => {
          callback?.(
            msg.type === "get-settings"
              ? { ok: true, settings: activeSettings }
              : { ok: true }
          );
        }),
        lastError: null
      }
    });

    let lastBlobContent = "";
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
      void (blob as Blob).text().then((text) => {
        lastBlobContent = text;
      });
      return "blob:subtitle-export-test";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      const filename = this.download;
      capturedDownloads.push({ filename, content: lastBlobContent });
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: vi.fn(async (text: string) => {
          clipboardText = text;
        })
      }
    });

    clipState.setSite("bilibili");
    clipState.setTitle("示例视频");
    clipState.setSelectedSubtitleId("sub-zh");
    clipState.setSelectedSubtitleUrl("https://sub/zh.json");
    clipState.setSelectedSubtitleLang("zh-CN");
    clipState.setSubtitleTrackIsManual(true);
    clipState.setRawSubtitleBody(RAW_MANUAL as never);
    clipState.setSubtitleBody(RAW_MANUAL as never);
    clipState.setSubtitles([
      {
        id: "sub-zh",
        lan: "zh-CN",
        lanDoc: "中文",
        subtitleUrl: "https://sub/zh.json",
        source: "player-wbi-v2"
      },
      {
        id: "sub-en",
        lan: "en-US",
        lanDoc: "English",
        subtitleUrl: "https://sub/en.json",
        source: "player-wbi-v2"
      }
    ] as never);
  });

  afterEach(() => {
    unsubscribeNotice?.();
    unsubscribeNotice = null;
    vi.restoreAllMocks();
  });

  it("开启侧边栏双语且副轨已就绪时，srt/vtt/txt 固定导出纯净单语主轨并遵守原始轴/断句轨分层", async () => {
    activeSettings = {
      ...activeSettings,
      bilingualSubtitles: true,
      includeTimestampInBody: true
    };
    clipState.applySecondarySubtitle({
      id: "sub-en",
      url: "https://sub/en.json",
      body: SECONDARY_MERGED as never
    });

    const blobTexts: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
      void (blob as Blob).text().then((text) => {
        blobTexts.push(text);
      });
      return "blob:mono-check";
    });

    expect(await runDownload("srt")).toBe(true);
    expect(await runDownload("vtt")).toBe(true);
    expect(await runDownload("txt")).toBe(true);
    await vi.waitFor(() => expect(blobTexts).toHaveLength(3));

    const { buildSrt, buildVtt, buildTxt } = await import("../../apps/extension/src/notes/render.js");
    expect(state.clip.subtitleBody.length).toBeLessThan(RAW_MANUAL.length);
    expect(blobTexts[0]).toBe(buildSrt(RAW_MANUAL, undefined, activeSettings));
    expect(blobTexts[0]).not.toContain("English merged");
    expect(blobTexts[1]).toBe(buildVtt(RAW_MANUAL, undefined, activeSettings));
    expect(blobTexts[1]).not.toContain("English merged");
    expect(blobTexts[2]).toBe(buildTxt(state.clip.subtitleBody, activeSettings));
    expect(blobTexts[2]).not.toContain("English merged");
    expect(capturedDownloads.map((d) => d.filename)).toEqual([
      "示例视频.zh-CN.srt",
      "示例视频.zh-CN.vtt",
      "示例视频.zh-CN.txt"
    ]);
    expect(notices).toEqual([]);
  });

  it("显式双语格式消费已就绪副轨并生成双语语种后缀文件名，且与侧边栏双语开关解耦", async () => {
    activeSettings = {
      ...activeSettings,
      bilingualSubtitles: false,
      bilingualDisplayOrder: "translation-first",
      includeTimestampInBody: false
    };
    clipState.applySecondarySubtitle({
      id: "sub-en",
      url: "https://sub/en.json",
      body: SECONDARY_MERGED as never
    });

    const blobTexts: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
      void (blob as Blob).text().then((text) => {
        blobTexts.push(text);
      });
      return "blob:bilingual-check";
    });

    expect(await runDownload("srt-bilingual")).toBe(true);
    expect(await runDownload("vtt-bilingual")).toBe(true);
    expect(await runDownload("txt-bilingual")).toBe(true);
    await vi.waitFor(() => expect(blobTexts).toHaveLength(3));

    expect(blobTexts[0]).toContain("English merged\nHello everyone");
    expect(blobTexts[1]).toContain("English merged\nHello everyone");
    expect(blobTexts[2]).toBe(
      "English merged\n  Hello everyone welcome back.\nEnglish merged\n  Second sentence."
    );
    expect(capturedDownloads.map((d) => d.filename)).toEqual([
      "示例视频.zh-CN+en-US.srt",
      "示例视频.zh-CN+en-US.vtt",
      "示例视频.zh-CN+en-US.txt"
    ]);
    expect(notices).toEqual([]);

    clipState.applySecondarySubtitle({
      id: "id_asr_translate-ja",
      url: "",
      body: [{ from: 0, to: 30, content: "日本語訳" }] as never
    });
    expect(await runDownload("srt-bilingual")).toBe(true);
    expect(capturedDownloads.at(-1)?.filename).toBe("示例视频.zh-CN+ja.srt");

    clipState.applySecondarySubtitle({
      id: "yt-tlang-yt-cc-.en-zh-Hans",
      url: "https://www.youtube.com/api/timedtext?v=abc&lang=en&tlang=zh-Hans",
      body: [{ from: 0, to: 30, content: "官方自动译文" }] as never
    });
    expect(await runDownload("vtt-bilingual")).toBe(true);
    expect(capturedDownloads.at(-1)?.filename).toBe("示例视频.zh-CN+zh-Hans.vtt");
  });

  it("副轨未加载时，双语格式安全回退单语主轨并提示、vtt-secondary 给出提示并返回 false，均不发起网络翻译请求", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    clipState.clearSecondarySubtitle();

    const blobTexts: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob: Blob | MediaSource) => {
      void (blob as Blob).text().then((text) => {
        blobTexts.push(text);
      });
      return "blob:fallback-check";
    });

    expect(await runDownload("srt-bilingual")).toBe(true);
    expect(await runDownload("vtt-bilingual")).toBe(true);
    expect(await runDownload("txt-bilingual")).toBe(true);
    await vi.waitFor(() => expect(blobTexts).toHaveLength(3));

    expect(capturedDownloads.map((d) => d.filename)).toEqual([
      "示例视频.zh-CN.srt",
      "示例视频.zh-CN.vtt",
      "示例视频.zh-CN.txt"
    ]);
    expect(notices).toEqual([
      "当前未加载副字幕，已导出主轨字幕。",
      "当前未加载副字幕，已导出主轨字幕。",
      "当前未加载副字幕，已导出主轨字幕。"
    ]);

    expect(await runDownload("vtt-secondary")).toBe(false);
    expect(notices.at(-1)).toBe("当前未加载副字幕，无法导出仅副轨 VTT。");
    expect(fetchSpy).not.toHaveBeenCalled();

    clipState.applySecondarySubtitle({
      id: "sub-en",
      url: "https://sub/en.json",
      body: SECONDARY_MERGED as never
    });
    expect(await runDownload("vtt-secondary")).toBe(true);
    await vi.waitFor(() => expect(blobTexts).toHaveLength(4));
    expect(capturedDownloads.at(-1)?.filename).toBe("示例视频.en-US.vtt");
    expect(blobTexts[3]).toContain("English merged");
    expect(blobTexts[3]).not.toContain("Hello");
  });

  it("copySubtitleTranscript 维持所见即所得并受 includeTimestampInBody 控制", async () => {
    clipState.applySecondarySubtitle({
      id: "sub-en",
      url: "https://sub/en.json",
      body: SECONDARY_MERGED as never
    });

    activeSettings = { ...activeSettings, bilingualSubtitles: true, includeTimestampInBody: true };
    expect(await runCopy()).toBe(true);
    expect(clipboardText).toBe(
      "0:00 Hello everyone welcome back.\n  English merged\n0:10 Second sentence.\n  English merged"
    );

    activeSettings = { ...activeSettings, bilingualSubtitles: false, includeTimestampInBody: false };
    expect(await runCopy()).toBe(true);
    expect(clipboardText).toBe("Hello everyone welcome back.\nSecond sentence.");
  });
});
