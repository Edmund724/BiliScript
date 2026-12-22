// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { installChromeHost } from "../helpers/chrome-host.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { clipState, state } from "@biliscript/reader/state/page-state";
import { YOUTUBE_UNIT_CID, encodeVideoStorageBvid } from "@biliscript/reader/shared/site";
import {
  NOTE_HIGHLIGHTS_STORAGE_KEY,
  addVideoHighlight,
  loadVideoHighlights,
  removeSubtitleIndexHighlights,
  resetHighlightMemoryStoreForTests,
  resolveHighlightVideoKey
} from "../../apps/extension/src/notes/highlights-store.js";
import { createVideoNotesToolExecutor } from "../../apps/extension/src/notes/video-notes-tool-executor.js";
import { resolveActiveSubtitleStore } from "../../apps/extension/src/subtitle/store-client.js";
import {
  currentHighlightVideoKey,
  getCachedHighlightVideoKey,
  refreshSubtitleHighlightsFromStore,
  removeSubtitleItemHighlight
} from "../../apps/extension/src/reader/subtitle/highlights-ui.js";
import {
  DEFAULT_NOTE_TEMPLATE,
  DEFAULT_YOUTUBE_NOTE_TEMPLATE,
  NOTE_TEMPLATE_VARIABLES_HELP
} from "@biliscript/core/notes/template-defaults";
import {
  buildNoteTemplateVariables,
  renderNoteTemplate
} from "@biliscript/core/notes/template";
import { renderCurrentVideoNote } from "../../apps/extension/src/notes/export-actions.js";
import { buildMarkdown, buildSrt, buildTxt } from "@biliscript/reader/notes/render";
import { createSecondaryLineResolver } from "@biliscript/reader/subtitle/alignment";

const YT_ID_A = "_a_b-C12_34";
const YT_ID_B = "-_987654321";
const BILI_ID = "BV1note99901";

const YT_ENCODED_A = encodeVideoStorageBvid("youtube", YT_ID_A);
const YT_ENCODED_B = encodeVideoStorageBvid("youtube", YT_ID_B);

async function seedMixedHighlightBuckets(totalVideos: number): Promise<void> {
  for (let idx = 0; idx < totalVideos; idx += 1) {
    const isYt = idx % 2 === 0;
    const key = isYt
      ? encodeVideoStorageBvid("youtube", `_${String(idx).padStart(9, "0")}A`)
      : `BV1mix${String(idx).padStart(6, "0")}`;
    await addVideoHighlight(key, {
      text: `highlight-${idx}`,
      from: idx,
      source: "subtitle",
      subtitleIndex: 0
    });
  }
}

function createGetSettingsResponder(noteExportTemplate: string) {
  return vi.fn((message: { type?: string }, callback?: (response: unknown) => void) => {
    const response =
      message?.type === "get-settings"
        ? {
            ok: true,
            settings: {
              ...DEFAULT_SETTINGS,
              noteExportTemplate
            }
          }
        : { ok: false };
    callback?.(response);
    return Promise.resolve(response);
  });
}

describe("多站点高亮存储键隔离、UI 同步与无上限持久化", () => {
  beforeEach(() => {
    resetModuleState();
    resetHighlightMemoryStoreForTests();
    installChromeHost();
  });

  afterEach(() => {
    resetHighlightMemoryStoreForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("resolveHighlightVideoKey 对 YouTube 生成编码键，绝不将 /watch 按 pathname 折叠，B 站保持不变", () => {
    expect(
      resolveHighlightVideoKey(YT_ID_A, `https://www.youtube.com/watch?v=${YT_ID_A}`, "youtube")
    ).toBe(YT_ENCODED_A);
    expect(resolveHighlightVideoKey(YT_ID_A, "", "youtube")).toBe(YT_ENCODED_A);
    expect(
      resolveHighlightVideoKey("", `https://www.youtube.com/watch?v=${YT_ID_B}&t=42s`)
    ).toBe(YT_ENCODED_B);
    expect(
      resolveHighlightVideoKey(YT_ENCODED_A, `https://www.youtube.com/watch?v=${YT_ID_A}`)
    ).toBe(YT_ENCODED_A);

    expect(resolveHighlightVideoKey("", "https://www.youtube.com/watch")).toBe("");
    expect(resolveHighlightVideoKey("", "https://www.youtube.com/watch?v=too-short", "youtube")).toBe(
      ""
    );

    expect(
      resolveHighlightVideoKey(BILI_ID, `https://www.bilibili.com/video/${BILI_ID}/`, "bilibili")
    ).toBe(BILI_ID);
    expect(
      resolveHighlightVideoKey("", "https://www.bilibili.com/festival/spring2026?from=feed")
    ).toBe("https://www.bilibili.com/festival/spring2026");
  });

  it("reader/subtitle/highlights-ui 按 site 解析 YouTube 高亮键并在多视频混合场景下零串扰", async () => {
    clipState.setSite("youtube");
    clipState.setBvid(YT_ID_A);
    clipState.setCid(YOUTUBE_UNIT_CID);
    clipState.setCurrentUrl(`https://www.youtube.com/watch?v=${YT_ID_A}`);

    expect(currentHighlightVideoKey()).toBe(YT_ENCODED_A);

    await addVideoHighlight(YT_ENCODED_A, {
      text: "YouTube A 重点句",
      from: 12,
      source: "subtitle",
      subtitleIndex: 1
    });
    await addVideoHighlight(YT_ENCODED_B, {
      text: "YouTube B 重点句",
      from: 24,
      source: "subtitle",
      subtitleIndex: 2
    });
    await addVideoHighlight(BILI_ID, {
      text: "B 站重点句",
      from: 36,
      source: "subtitle",
      subtitleIndex: 3
    });

    await refreshSubtitleHighlightsFromStore();
    expect(getCachedHighlightVideoKey()).toBe(YT_ENCODED_A);

    expect(await removeSubtitleItemHighlight(1)).toBe(true);
    expect(await loadVideoHighlights(YT_ENCODED_A)).toEqual([]);
    expect(await loadVideoHighlights(YT_ENCODED_B)).toHaveLength(1);
    expect(await loadVideoHighlights(BILI_ID)).toHaveLength(1);
  });

  it("混合写入 150 个 YouTube 与 B 站高亮桶 100% 保留无静默淘汰且无键碰撞", async () => {
    let now = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => {
      now += 10;
      return now;
    });

    await seedMixedHighlightBuckets(150);

    expect(await chrome.storage.local.get(NOTE_HIGHLIGHTS_STORAGE_KEY)).toEqual({});
    expect(await loadVideoHighlights(encodeVideoStorageBvid("youtube", `_${String(0).padStart(9, "0")}A`))).toHaveLength(1);
    expect(await loadVideoHighlights(`BV1mix${String(1).padStart(6, "0")}`)).toHaveLength(1);
    expect(await loadVideoHighlights(encodeVideoStorageBvid("youtube", `_${String(2).padStart(9, "0")}A`))).toHaveLength(1);
    expect(await loadVideoHighlights(`BV1mix${String(149).padStart(6, "0")}`)).toHaveLength(1);
  });
});

describe("多站点导出模板、{{videoId}}/{{site}} 与 bilingualDisplayOrder 统一", () => {
  beforeEach(() => {
    resetModuleState();
    resetHighlightMemoryStoreForTests();
    installChromeHost();
  });

  afterEach(() => {
    resetHighlightMemoryStoreForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("NOTE_TEMPLATE_VARIABLES_HELP 包含 {{videoId}} 与 {{site}} 且不再含 {{quotes}}，YouTube 默认模板与自定义模板行为正确且零内部键泄漏", () => {
    expect(NOTE_TEMPLATE_VARIABLES_HELP).toContain("{{videoId}}");
    expect(NOTE_TEMPLATE_VARIABLES_HELP).toContain("{{site}}");
    expect(NOTE_TEMPLATE_VARIABLES_HELP).not.toContain("{{quotes}}");

    const ytVars = buildNoteTemplateVariables({
      meta: {
        site: "youtube",
        title: "YouTube 技术讲解",
        bvid: YT_ID_A,
        author: "Channel Author",
        url: `https://www.youtube.com/watch?v=${YT_ID_A}`,
        uploadDate: "2026-11-24",
        description: "Video summary"
      },
      body: [{ from: 10, to: 15, content: "Hello world" }],
      overview: {
        summary: "概览摘要",
        chapters: [{ from: 0, to: 60, title: "Intro", summary: "Kickoff" }]
      }
    });

    expect(ytVars.videoId).toBe(YT_ID_A);
    expect(ytVars.bvid).toBe(YT_ID_A);
    expect(ytVars.site).toBe("youtube");

    const defaultRendered = renderNoteTemplate("", ytVars);
    expect(defaultRendered).toContain(`videoId: "${YT_ID_A}"`);
    expect(defaultRendered).not.toContain("video_id:");
    expect(defaultRendered).toContain("- 作者：Channel Author");
    expect(defaultRendered).not.toContain('bvid: "');
    expect(defaultRendered).not.toContain("- UP主：");
    expect(defaultRendered).not.toContain("yt~");
    expect(defaultRendered).not.toContain("## 金句");
    expect(defaultRendered).not.toContain("Hello world");

    const normalizedDefaultRendered = renderNoteTemplate(DEFAULT_NOTE_TEMPLATE, ytVars);
    expect(normalizedDefaultRendered).toBe(defaultRendered);

    const customTemplate = "# {{title}}\n- site: {{site}}\n- videoId: {{videoId}}\n- bvid: {{bvid}}\n- UP主：{{author}}";
    const customRendered = renderNoteTemplate(customTemplate, ytVars);
    expect(customRendered).toBe(
      `# YouTube 技术讲解\n- site: youtube\n- videoId: ${YT_ID_A}\n- bvid: ${YT_ID_A}\n- UP主：Channel Author`
    );

    const leakedInputVars = buildNoteTemplateVariables({
      meta: {
        site: "youtube",
        title: "",
        bvid: YT_ENCODED_A,
        author: "Creator",
        url: `https://www.youtube.com/watch?v=${YT_ID_A}`
      }
    });
    expect(leakedInputVars.title).toBe(YT_ID_A);
    expect(leakedInputVars.bvid).toBe(YT_ID_A);
    expect(leakedInputVars.videoId).toBe(YT_ID_A);
    const leakedRendered = renderNoteTemplate(DEFAULT_YOUTUBE_NOTE_TEMPLATE, leakedInputVars);
    expect(leakedRendered).toContain(`videoId: "${YT_ID_A}"`);
    expect(leakedRendered).not.toContain("yt~");

    const biliVars = buildNoteTemplateVariables({
      meta: {
        site: "bilibili",
        title: "B站视频",
        bvid: BILI_ID,
        author: "B站UP",
        url: `https://www.bilibili.com/video/${BILI_ID}/`,
        uploadDate: "2026-11-24"
      }
    });
    expect(biliVars.site).toBe("bilibili");
    expect(biliVars.bvid).toBe(BILI_ID);
    expect(biliVars.videoId).toBe(BILI_ID);
    const biliDefaultRendered = renderNoteTemplate("", biliVars);
    expect(biliDefaultRendered).toContain(`bvid: "${BILI_ID}"`);
    expect(biliDefaultRendered).toContain("- UP主：B站UP");
    expect(biliDefaultRendered).not.toContain("videoId:");
  });

  it("renderCurrentVideoNote 端到端读取 YouTube 高亮与默认模板，输出原 11 位 ID 与零 yt~ 泄漏", async () => {
    await addVideoHighlight(YT_ENCODED_B, {
      text: "Key insight from YouTube",
      from: 65,
      source: "subtitle",
      subtitleIndex: 0
    });

    clipState.setSite("youtube");
    clipState.setBvid(YT_ID_B);
    clipState.setCid(YOUTUBE_UNIT_CID);
    clipState.setTitle("YouTube 端到端笔记");
    clipState.setAuthor("Demo Channel");
    clipState.setUploadDate("2026-11-24");
    clipState.setCurrentUrl(`https://www.youtube.com/watch?v=${YT_ID_B}&biliscript_reader=1`);
    clipState.setSubtitleBody([{ from: 65, to: 70, content: "Key insight from YouTube" }]);

    const sendSpy = createGetSettingsResponder(DEFAULT_NOTE_TEMPLATE);
    (globalThis.chrome.runtime as unknown as { sendMessage: unknown }).sendMessage = sendSpy;

    const rendered = await renderCurrentVideoNote();
    expect(sendSpy).toHaveBeenCalledWith({ type: "get-settings" }, expect.any(Function));
    expect(rendered.site).toBe("youtube");
    expect(rendered.videoId).toBe(YT_ID_B);
    expect(rendered.bvid).toBe(YT_ID_B);
    expect(rendered.fileName).toBe("2026-11-24-YouTube 端到端笔记.md");
    expect(rendered.markdown).toContain(`videoId: "${YT_ID_B}"`);
    expect(rendered.markdown).toContain("- 作者：Demo Channel");
    expect(rendered.markdown).toContain(`source: "https://www.youtube.com/watch?v=${YT_ID_B}"`);
    expect(rendered.markdown).toContain("- `1:05` Key insight from YouTube");
    expect(rendered.markdown).not.toContain("yt~");
    expect(rendered.markdown).not.toContain("biliscript_reader");

    (globalThis.chrome.runtime as unknown as { sendMessage: unknown }).sendMessage =
      createGetSettingsResponder("# {{title}}\n- UP主：{{author}}\n- ID：{{videoId}}/{{bvid}}");
    const customRendered = await renderCurrentVideoNote();
    expect(customRendered.markdown).toBe(
      `# YouTube 端到端笔记\n- UP主：Demo Channel\n- ID：${YT_ID_B}/${YT_ID_B}`
    );
  });

  it("bilingualDisplayOrder 在 Markdown / SRT / TXT 与模板 {{subtitles}} 导出中保持一致", () => {
    const primary = [
      { from: 0, to: 4, content: "First English sentence." },
      { from: 4, to: 8, content: "Second English sentence." }
    ];
    const secondary = [
      { from: 0, to: 4, content: "第一句中文译文。" },
      { from: 4, to: 8, content: "第二句中文译文。" }
    ];

    state.setSettings({
      ...DEFAULT_SETTINGS,
      bilingualSubtitles: true,
      bilingualDisplayOrder: "original-first",
      includeTimestampInBody: true
    });
    clipState.setSubtitleBody(primary);
    clipState.applySecondarySubtitle({
      id: "id_en_translate-zh-CN",
      url: "",
      body: secondary
    });
    const resolver = createSecondaryLineResolver();

    const originalMd = buildMarkdown({}, primary, state.settings, resolver);
    const originalSrt = buildSrt(primary, resolver, state.settings);
    const originalTxt = buildTxt(primary, state.settings, resolver);
    expect(originalMd).toContain("`0:00` First English sentence.\n  第一句中文译文。");
    expect(originalSrt).toContain("1\n00:00:00,000 --> 00:00:04,000\nFirst English sentence.\n第一句中文译文。");
    expect(originalTxt).toContain("0:00 First English sentence.\n  第一句中文译文。");

    const translationFirstSettings = {
      ...state.settings,
      bilingualDisplayOrder: "translation-first" as const
    };
    state.setSettings(translationFirstSettings);

    const trMd = buildMarkdown({}, primary, translationFirstSettings, resolver);
    const trSrt = buildSrt(primary, resolver, translationFirstSettings);
    const trTxt = buildTxt(primary, translationFirstSettings, resolver);
    const trTemplate = renderNoteTemplate(
      "{{subtitles}}",
      buildNoteTemplateVariables({
        meta: { site: "youtube", bvid: YT_ID_A, title: "Bilingual" },
        body: primary,
        settings: translationFirstSettings,
        ...(resolver !== undefined ? { secondaryFor: resolver } : {})
      })
    );

    expect(trMd).toContain("`0:00` 第一句中文译文。\n  First English sentence.");
    expect(trSrt).toContain("1\n00:00:00,000 --> 00:00:04,000\n第一句中文译文。\nFirst English sentence.");
    expect(trTxt).toContain("0:00 第一句中文译文。\n  First English sentence.");
    expect(trTemplate).toBe("`0:00` 第一句中文译文。\n  First English sentence.\n`0:04` 第二句中文译文。\n  Second English sentence.");
  });
});

function flushMicrotasks(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve());
}

describe("高亮存储进程内串行写队列（并发读写不丢条目）", () => {
  beforeEach(() => {
    resetModuleState();
    resetHighlightMemoryStoreForTests();
    installChromeHost();
  });

  afterEach(() => {
    resetHighlightMemoryStoreForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("并发触发划词高亮与 AI 笔记工具写入时按序串行落盘，全部条目完整保留", async () => {
    const store = resolveActiveSubtitleStore();
    const rawGet = store.getNoteHighlights.bind(store);
    const rawPut = store.putNoteHighlights.bind(store);
    const trace: string[] = [];

    vi.spyOn(store, "getNoteHighlights").mockImplementation(async (videoKey) => {
      trace.push("get:start");
      await flushMicrotasks();
      const record = await rawGet(videoKey);
      trace.push("get:end");
      return record;
    });
    vi.spyOn(store, "putNoteHighlights").mockImplementation(async (record) => {
      trace.push("put:start");
      await flushMicrotasks();
      await rawPut(record);
      trace.push("put:end");
    });

    const executeVideoNotesTool = createVideoNotesToolExecutor({
      getActiveContext: () => ({
        site: "bilibili",
        bvid: BILI_ID,
        cid: "1",
        aid: "1",
        url: `https://www.bilibili.com/video/${BILI_ID}/`,
        contextKey: `bilibili:${BILI_ID}`
      })
    });

    const [u1, ai1, u2, ai2] = await Promise.all([
      addVideoHighlight(BILI_ID, { text: "用户划词 1", from: 10, source: "subtitle", subtitleIndex: 0 }),
      executeVideoNotesTool({ action: "add_highlight", text: "AI 笔记金句 1", timestamp: 20, source: "subtitle" }),
      addVideoHighlight(BILI_ID, { text: "用户划词 2", from: 30, source: "subtitle", subtitleIndex: 2 }),
      executeVideoNotesTool({ action: "add_highlight", text: "AI 笔记金句 2", timestamp: 40, source: "overview" })
    ]);

    expect(u1.added).toBe(true);
    expect(ai1.ok).toBe(true);
    expect(u2.added).toBe(true);
    expect(ai2.ok).toBe(true);
    expect(trace).toEqual([
      "get:start", "get:end", "put:start", "put:end",
      "get:start", "get:end", "put:start", "put:end",
      "get:start", "get:end", "put:start", "put:end",
      "get:start", "get:end", "put:start", "put:end"
    ]);

    const saved = await loadVideoHighlights(BILI_ID);
    expect(saved.map((item) => item.text)).toEqual([
      "用户划词 1",
      "AI 笔记金句 1",
      "用户划词 2",
      "AI 笔记金句 2"
    ]);
  });

  it("并发快速连续取消多行与新增混合执行，单次写入异常不阻塞后续排队写入", async () => {
    await addVideoHighlight(BILI_ID, { text: "句 0", from: 1, source: "subtitle", subtitleIndex: 0 });
    await addVideoHighlight(BILI_ID, { text: "句 1", from: 2, source: "subtitle", subtitleIndex: 1 });
    await addVideoHighlight(BILI_ID, { text: "句 2", from: 3, source: "subtitle", subtitleIndex: 2 });

    const store = resolveActiveSubtitleStore();
    const rawPut = store.putNoteHighlights.bind(store);
    vi.spyOn(store, "putNoteHighlights")
      .mockImplementationOnce(async (record) => {
        await flushMicrotasks();
        await rawPut(record);
      })
      .mockImplementationOnce(async () => {
        await flushMicrotasks();
        throw new Error("QuotaExceededError");
      })
      .mockImplementation(async (record) => {
        await flushMicrotasks();
        await rawPut(record);
      });

    const settled = await Promise.allSettled([
      removeSubtitleIndexHighlights(BILI_ID, 0),
      addVideoHighlight(BILI_ID, { text: "失败条目", from: 4, source: "subtitle", subtitleIndex: 3 }),
      removeSubtitleIndexHighlights(BILI_ID, 2),
      addVideoHighlight(BILI_ID, { text: "句 4", from: 5, source: "subtitle", subtitleIndex: 4 })
    ]);

    expect(settled[0].status).toBe("fulfilled");
    expect(settled[1].status).toBe("rejected");
    expect(settled[2].status).toBe("fulfilled");
    expect(settled[3].status).toBe("fulfilled");

    const saved = await loadVideoHighlights(BILI_ID);
    expect(saved.map((item) => item.text)).toEqual(["句 1", "句 4"]);
  });
});
