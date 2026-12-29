import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { buildNotices } from "../../scripts/build-notices.mjs";

function noticePath() {
  const dir = mkdtempSync(join(tmpdir(), "biliscript-notices-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "third-party-notices.txt");
}

function text(file: string) {
  return readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim();
}

it("双端离线清单保留上游 MIT 原文、Mermaid 附加声明与各自分发的组件", async () => {
  const extensionPath = noticePath();
  const androidPath = noticePath();
  await buildNotices("extension", extensionPath);
  await buildNotices("android", androidPath);

  const extension = text(extensionPath);
  const android = text(androidPath);
  const original = text("vendor/notices/Bilibili-Obsidian-Clipper.LICENSE.txt");
  const mermaid = text("packages/reader/node_modules/@mermaid-js/core/THIRD_PARTY_NOTICES");
  const media = JSON.parse(text("apps/extension/node_modules/mediabunny/package.json"));
  expect(original).toContain("Copyright (c) 2026 haixiong1997");
  expect(extension).toContain(original);
  expect(android).toContain(original);
  expect(extension).toContain(mermaid);
  expect(android).not.toContain(mermaid);
  expect(extension).toContain(`https://github.com/Vanilagy/mediabunny/tree/v${media.version}/src`);
  expect(extension).toContain(text("apps/extension/node_modules/mediabunny/LICENSE"));
  expect(extension).toContain(text("apps/extension/public/icons/kubai-icons.THIRD-PARTY-NOTICES.txt"));
  expect(extension).toContain("simple-icons");
  expect(android).toContain("simple-icons");
  expect(extension).toContain(text("vendor/notices/simple-icons.LICENSE.md"));
  expect(android).toContain(text("vendor/notices/simple-icons.LICENSE.md"));
  expect(extension).toContain("@lobehub/icons-static-svg");
  expect(android).toContain("@lobehub/icons-static-svg");
  expect(extension).toContain("Silero Team");
  expect(extension).not.toContain("QuickJS");
  expect(android).toContain("QuickJS");
  expect(android).toContain("com.caverock:androidsvg-aar:1.4");
  expect(android).toContain(text("vendor/maradona/NOTICE"));
  expect(android).toContain(text("vendor/maradona/LICENSE"));
  expect(extension).not.toContain("Maradona");
  expect(extension).not.toContain("AndroidSVG");
  expect(android).toContain("KaTeX font files");
  expect(android).toContain(text("vendor/material-symbols.LICENSE.txt"));
  expect(android).not.toContain("Mediabunny");
  expect(android).not.toContain("Silero Team");
});

it("Gradle 提供未核对的依赖时中止清单生成并指出变化", async () => {
  vi.stubEnv("BILISCRIPT_ANDROID_MODULES", "example:unreviewed:1.0");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  await expect(buildNotices("android", noticePath())).rejects.toThrow("example:unreviewed:1.0");
});
