import fs from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SETTINGS_SEARCH_INDEX,
  highlightSettingsSearchText,
  parseSettingsSearchIndex,
  resolveSettingsSearchEntries,
  searchSettings,
  splitSettingsSearchTokens
} from "@biliscript/core/settings/search";

describe("设置搜索索引与匹配", () => {
  it("按名称完全匹配、前缀、包含、别名、路径的层级排序", () => {
    const ids = searchSettings("extension", "主题").map((hit) => hit.entry.item.id);
    expect(ids.indexOf("appearance.headerThemeBtn")).toBeLessThan(ids.indexOf("appearance.theme"));
    expect(ids.indexOf("appearance.theme")).toBeLessThan(ids.indexOf("shortcuts.toggleTheme"));
  });

  it("名称完全匹配优先于更短的名称包含匹配", () => {
    const hits = searchSettings("extension", "语速", { live: true, tts: true });
    const ttsRate = hits.findIndex((hit) => hit.entry.item.id === "tts.rate");
    const liveRate = hits.findIndex((hit) => hit.entry.item.id === "live.voiceSpeed");
    expect(hits[ttsRate]?.score).toBeLessThan(hits[liveRate]?.score ?? 99);
  });

  it("多关键词按 AND 命中且忽略顺序与大小写", () => {
    const left = searchSettings("extension", "字号 排版");
    const right = searchSettings("extension", "  排版   字号 ");
    expect(left.map((hit) => hit.entry.item.id)).toEqual(["appearance.fontSizeScale"]);
    expect(right.map((hit) => hit.entry.item.id)).toEqual(left.map((hit) => hit.entry.item.id));
    expect(splitSettingsSearchTokens("  API   key  ")).toEqual(["api", "key"]);
  });

  it("支持中英文别名与路径命中", () => {
    expect(searchSettings("extension", "api key").map((hit) => hit.entry.item.id)).toContain("backup.includeSecrets");
    expect(searchSettings("extension", "OCR", { ocr: true }).map((hit) => hit.entry.item.id)).toContain("ocr.enabled");
    expect(searchSettings("extension", "播放器").map((hit) => hit.entry.item.id)).toContain("player.autoOpenReader");
  });

  it("相同层级按名称长度与索引顺序稳定排序", () => {
    const hits = searchSettings("extension", "音量", { live: true, tts: true });
    const ids = hits.map((hit) => hit.entry.item.id);
    expect(ids).toContain("live.voiceVolume");
    expect(ids).toContain("appearance.speechVolume");
    expect(hits.map((hit) => hit.score)).toEqual([...hits.map((hit) => hit.score)].sort((a, b) => a - b));
    expect(searchSettings("extension", "音量", { live: true, tts: true }).map((hit) => hit.entry.item.id)).toEqual(ids);
  });

  it("能力缺失项不进入候选", () => {
    const withoutAgent = resolveSettingsSearchEntries("extension", {});
    const withAgent = resolveSettingsSearchEntries("extension", { agent: true });
    expect(withoutAgent.some((entry) => entry.item.id === "agent.enable")).toBe(false);
    expect(withAgent.some((entry) => entry.item.id === "agent.enable")).toBe(true);
    expect(searchSettings("extension", "实时伴看", {}).some((hit) => hit.entry.meta.capability === "live")).toBe(false);
    expect(searchSettings("extension", "伴看音量", { live: true }).map((hit) => hit.entry.item.id)).toContain("live.voiceVolume");
  });

  it("平台专属设置只出现在对应平台", () => {
    const extensionIds = new Set(resolveSettingsSearchEntries("extension").map((entry) => entry.item.id));
    const androidIds = new Set(resolveSettingsSearchEntries("android").map((entry) => entry.item.id));
    expect(extensionIds.has("notes.promptPreset")).toBe(true);
    expect(androidIds.has("notes.promptPreset")).toBe(false);
    expect(androidIds.has("transfer.receive")).toBe(true);
    expect(extensionIds.has("transfer.receive")).toBe(false);
    expect(searchSettings("android", "明暗模式").map((hit) => hit.entry.item.id)).toContain("appearance.theme");
  });

  it("空查询与无匹配查询返回空结果", () => {
    expect(searchSettings("extension", "   ")).toEqual([]);
    expect(searchSettings("extension", "不存在的设置项")).toEqual([]);
  });

  it("高亮合并重叠命中片段并保留原始文本", () => {
    expect(highlightSettingsSearchText("字幕翻译平台", "字幕 翻译")).toEqual([
      { text: "字幕翻译", highlighted: true },
      { text: "平台", highlighted: false }
    ]);
    expect(highlightSettingsSearchText("AI 模型平台", "模型")).toEqual([
      { text: "AI ", highlighted: false },
      { text: "模型", highlighted: true },
      { text: "平台", highlighted: false }
    ]);
    expect(highlightSettingsSearchText("设置", " ")).toEqual([{ text: "设置", highlighted: false }]);
  });

  it("索引声明格式错误时抛出异常", () => {
    expect(() => parseSettingsSearchIndex({ version: 2, items: [] })).toThrow(/version/);
    expect(() => parseSettingsSearchIndex({
      version: 1,
      items: [{ id: "a", title: "A", aliases: [], path: [], platforms: { extension: { view: "root" } } }, {
        id: "a", title: "B", aliases: [], path: [], platforms: { extension: { view: "root" } }
      }]
    })).toThrow(/duplicate/);
  });

  it("清单覆盖双端且 id 唯一", () => {
    const ids = SETTINGS_SEARCH_INDEX.items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.some((id) => id.startsWith("notes."))).toBe(true);
    expect(ids.some((id) => id.startsWith("transfer."))).toBe(true);
  });

  it("Android 源码锚点键与清单 android 平台条目一一对应", () => {
    const directories = [
      "apps/android/native/app/src/main/java/com/biliscript/android/ui/settings",
      "packages/mobile-ui/src/commonMain/kotlin/com/biliscript/mobile/settings"
    ];
    const files = directories.flatMap((dir) =>
      fs.readdirSync(dir).filter((file) => file.endsWith(".kt")).map((file) => join(dir, file))
    );
    const patterns = [
      /searchKey\s*=\s*"([^"]+)"/g,
      /addSearchKey\s*=\s*"([^"]+)"/g,
      /settingsSearchAnchor\("([^"]+)"\)/g
    ];
    const keys = new Set(files.flatMap((file) => {
      const source = fs.readFileSync(file, "utf8");
      return patterns.flatMap((pattern) => Array.from(source.matchAll(pattern), (match) => match[1]));
    }));
    const androidIds = new Set(
      SETTINGS_SEARCH_INDEX.items
        .filter((item) => item.platforms.android !== undefined)
        .map((item) => item.id)
    );
    expect([...keys].filter((key) => !androidIds.has(key))).toEqual([]);
    expect([...androidIds].filter((id) => !keys.has(id))).toEqual([]);
  });
});
