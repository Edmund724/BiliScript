import { build } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildNotices } from "../../../scripts/build-notices.mjs";

const root = resolve(import.meta.dirname, "../../..");
const iosAnchors = new Set([
  "ai.addProvider", "ai.costGuard", "asr.addProvider", "asr.defaultProvider", "asr.language",
  "appearance.theme", "appearance.palette", "appearance.fontSizeScale",
  "appearance.readingFont", "tts.platform", "tts.voice", "tts.rate", "tts.volume", "tts.preview", "tts.addProvider",
  "overview.videoOpenMode", "overview.summaryMode", "overview.autoGenerate", "overview.includeComments", "overview.includeDanmaku",
  "chat.autoGenerateQuestions", "chat.followUpMode", "chat.sendOnEnter",
  "search.enabled", "search.defaultProvider", "search.allowPaid", "search.addProvider",
  "subtitle.translateSource", "subtitle.translateModel", "subtitle.targetLang", "subtitle.exportFormat",
  "subtitle.exportIncludeDate", "subtitle.includeTimestamp",
  "storage.cacheMax", "storage.chatHistoryMax", "storage.clearCache",
  "backup.share", "backup.saveLocal", "backup.import", "transfer.receive", "about.copyVersion", "about.license"
]);

function iosIndex({ version, items }) {
  const missing = new Set(iosAnchors);
  const entries = items.filter(item => iosAnchors.has(item.id)).map(({ platforms, ...item }) => {
    const meta = platforms.android;
    if (!missing.delete(item.id) || !meta?.section || meta.capability) {
      throw new Error(`请核对 iOS 设置入口 ${item.id} 的唯一性、分区和能力限制。`);
    }
    const ios = item.id === "storage.chatHistoryMax" ? { ...meta, title: "普通对话保留上限" } : meta;
    return { ...item, platforms: { ios } };
  });
  if (missing.size) throw new Error(`iOS 设置索引缺少 ${[...missing].join("、")}，请核对共享索引。`);
  return { version, items: entries };
}

async function writeSearchIndex(platform, out) {
  const raw = await readFile(resolve(root, "packages/core/src/settings/search-index.json"), "utf8");
  const search = JSON.parse(raw);
  if (search.version !== 1 || !Array.isArray(search.items)) {
    throw new Error("移动端只支持版本 1 的设置索引，请核对共享索引和 Kotlin 解析器。");
  }
  // Android 由运行时按设备能力筛选。鸿蒙离线样本尚无设置入口。
  const index = platform === "android" ? raw : JSON.stringify(
    platform === "ios" ? iosIndex(search) : { version: search.version, items: [] }
  );
  await writeFile(resolve(out, "settings-search-index.json"), index);
}

async function copyReadingFont(dir) {
  await mkdir(dir, { recursive: true });
  await copyFile(resolve(root, "packages/core/src/shared/reading-font.json"), resolve(dir, "reading-font.json"));
  for (const name of ["MiSans-LICENSE.pdf", "sample-15.webp", "sample-20.webp"]) {
    await copyFile(resolve(root, "packages/reader/assets/reading-font", name), resolve(dir, name));
  }
}

async function aboutPayload(platform) {
  const { outputFiles } = await build({
    absWorkingDir: root, entryPoints: ["@biliscript/core/shared/about"],
    platform: "node", format: "esm", bundle: true, write: false
  });
  const about = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
  if (platform === "ios") return about.getAboutPayload("ios");
  return {
    appName: "BiliScript",
    tagline: "鸿蒙离线双语阅读样本",
    licenseName: about.BILISCRIPT_LICENSE_NAME,
    licenseUrl: about.BILISCRIPT_ABOUT_URLS.license,
    licenseText: about.BILISCRIPT_LICENSE_TEXT,
    links: about.ABOUT_EXTERNAL_LINKS.filter(item => item.id === "github"),
    attributions: about.ABOUT_ATTRIBUTIONS.filter(item => item.name === "Bilibili-Obsidian-Clipper"),
    disclaimers: [{
      title: "离线样本",
      body: "双语字幕和回放应答随包提供，仅在内存中处理，不连接外站或写入书架。"
    }]
  };
}

export async function prepareSettingsAssets(platform, out) {
  if (!["android", "ios", "harmony"].includes(platform)) throw new Error(`未知的移动端宿主 ${platform}`);
  await mkdir(out, { recursive: true });
  await writeSearchIndex(platform, out);
  if (platform === "android") {
    // Android 的关于页由 worker 返回，第三方声明随 worker 打包。
    await copyReadingFont(resolve(out, "reading-font"));
    return;
  }
  if (platform === "ios") {
    await copyReadingFont(out);
    const resources = resolve(root, "apps/android/native/app/src/main/resources/META-INF");
    for (const name of ["provider_icons_license.txt", "compose_latex_license.txt"]) {
      await copyFile(resolve(resources, name), resolve(out, name));
    }
  }
  await writeFile(resolve(out, "about.json"), JSON.stringify(await aboutPayload(platform)));
  await buildNotices(platform, resolve(out, "third-party-notices.txt"));
}
