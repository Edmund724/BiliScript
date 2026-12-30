import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { getAboutPayload } from "@biliscript/core/shared/about";
import { prepareSettingsAssets } from "../../packages/mobile-core/scripts/prepare-assets.mjs";

function destination() {
  const dir = mkdtempSync(join(tmpdir(), "biliscript-mobile-assets-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

it("Android 保留按设备筛选的完整索引，iOS 只输出可导航的设置与自己的关于页", async () => {
  const android = destination();
  const ios = destination();
  await prepareSettingsAssets("android", android);
  await prepareSettingsAssets("ios", ios);

  expect(readFileSync(join(android, "settings-search-index.json"), "utf8"))
    .toBe(readFileSync("packages/core/src/settings/search-index.json", "utf8"));
  expect(readFileSync(join(android, "reading-font/MiSans-LICENSE.pdf")))
    .toEqual(readFileSync(join(ios, "MiSans-LICENSE.pdf")));
  const index = readFileSync(join(ios, "settings-search-index.json"), "utf8");
  expect(JSON.parse(index).items).toContainEqual(expect.objectContaining({
    id: "storage.chatHistoryMax",
    platforms: { ios: expect.objectContaining({ title: "普通对话保留上限", section: "storage" }) }
  }));
  expect(index).toContain("about.license");
  expect(index).not.toContain("about.checkUpdate");
  expect(index).not.toContain("liveCaption.platform");
  expect(JSON.parse(readFileSync(join(ios, "about.json"), "utf8"))).toEqual(getAboutPayload("ios"));
  expect(readFileSync(join(ios, "third-party-notices.txt"), "utf8")).toContain("QuickJS");
});

it("鸿蒙打包正式关于页、阅读字体协议、图标与实际解析依赖声明", async () => {
  const out = destination();
  const modules = "sample:shared-ohosarm64:1\nsample:shared-ohosx64:1";
  vi.stubEnv("BILISCRIPT_HARMONY_MODULES", modules);
  onTestFinished(() => { vi.unstubAllEnvs(); });
  await prepareSettingsAssets("harmony", out);

  expect(readdirSync(out).sort()).toEqual([
    "MiSans-LICENSE.pdf",
    "about.json",
    "reading-font.json",
    "sample-15.webp",
    "sample-20.webp",
    "settings-search-index.json",
    "third-party-notices.txt"
  ]);
  expect(JSON.parse(readFileSync(join(out, "settings-search-index.json"), "utf8"))).toEqual({ version: 1, items: [] });
  expect(readFileSync(join(out, "MiSans-LICENSE.pdf")))
    .toEqual(readFileSync("packages/reader/assets/reading-font/MiSans-LICENSE.pdf"));
  expect(JSON.parse(readFileSync(join(out, "about.json"), "utf8"))).toEqual(getAboutPayload("harmony"));
  const about = JSON.parse(readFileSync(join(out, "about.json"), "utf8"));
  expect(about.licenseText).toBe(readFileSync("LICENSE", "utf8").trim().replaceAll("\r\n", "\n"));
  const notices = readFileSync(join(out, "third-party-notices.txt"), "utf8");
  expect(notices).toContain(modules);
  expect(notices).toContain("@lobehub/icons-static-svg");
  expect(notices).toContain("simple-icons");
  expect(notices).toContain("Google Material Symbols");
  expect(notices).toContain("Compose LaTeX");
  expect(notices).toContain("KaTeX font files");
  expect(notices).toContain("MiSans");
  expect(notices).toContain("Maradona");
  expect(notices).not.toMatch(/QuickJS|@mermaid-js|AndroidSVG|CameraX/);
});
