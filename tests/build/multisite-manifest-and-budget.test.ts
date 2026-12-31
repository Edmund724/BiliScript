// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { ASR_PROVIDER_PRESETS, PRESETS } from "@biliscript/core/settings/presets";
import { moduleIdToAbsPath } from "../../scripts/b2-shared-closure.js";
import { ALL_GROUPS } from "../../scripts/build-content.js";
import { shouldEnforceSizeBudget } from "../../scripts/build-guards.js";
import { deriveFirefoxManifest } from "../../scripts/firefox-manifest.js";

const ROOT = process.cwd();
const readJson = <T>(rel: string): T => JSON.parse(readFileSync(resolve(ROOT, rel), "utf8")) as T;
const readText = (rel: string): string => readFileSync(resolve(ROOT, rel), "utf8");

async function buildResidentBundleForBudgetTest() {
  const extensionRoot = resolve(ROOT, "apps", "extension", "src");
  const targetSources = new Set(Object.values(ALL_GROUPS).flatMap(group =>
    group.entries.map(entry => moduleIdToAbsPath(entry, extensionRoot))
  ));
  const bridgePlugin = {
    name: "test-b2-dynamic-bridge",
    setup(buildApi: {
      onResolve: (
        opts: { filter: RegExp },
        cb: (args: { kind: string; resolveDir: string; path: string }) =>
          | { path: string; namespace: string }
          | undefined
      ) => void;
      onLoad: (
        opts: { filter: RegExp; namespace: string },
        cb: (args: { path: string }) => { contents: string; loader: "js" }
      ) => void;
    }) {
      buildApi.onResolve({ filter: /^(?:\.\.?\/|@biliscript\/)/ }, (args) => {
        if (args.kind !== "dynamic-import") return undefined;
        const resolved = moduleIdToAbsPath(args.path, args.resolveDir);
        const candidates = resolved.endsWith(".js")
          ? [resolved, `${resolved.slice(0, -3)}.ts`]
          : [resolved, `${resolved}.ts`];
        const hit = candidates.find((c) => targetSources.has(c));
        return hit ? { path: hit, namespace: "test-b2-remote" } : undefined;
      });
      buildApi.onLoad({ filter: /.*/, namespace: "test-b2-remote" }, (args) => ({
        contents: `module.exports = globalThis.__BILISCRIPT_LOAD_CHUNK__("g-test", ${JSON.stringify(args.path)}, false);`,
        loader: "js",
      }));
    },
  };

  const result = await build({
    stdin: {
      contents: `import "./entry/content.ts";\nglobalThis.__BILISCRIPT_LOAD_CHUNK__ = globalThis.__BILISCRIPT_LOAD_CHUNK__ || (async () => ({}));`,
      resolveDir: extensionRoot,
      loader: "ts",
      sourcefile: "test-resident-entry.ts",
    },
    bundle: true,
    splitting: false,
    write: false,
    format: "iife",
    platform: "browser",
    minify: true,
    target: "chrome120",
    metafile: true,
    plugins: [bridgePlugin],
  });

  const out = result.outputFiles[0];
  return {
    residentText: out.text,
    residentInputs: Object.keys(result.metafile.inputs),
  };
}

async function buildBackgroundBundleForBudgetTest() {
  const extensionRoot = resolve(ROOT, "apps", "extension", "src");
  const result = await build({
    entryPoints: [resolve(extensionRoot, "entry", "background.ts")],
    bundle: true,
    splitting: false,
    write: false,
    format: "esm",
    platform: "browser",
    minify: true,
    target: "chrome120",
    metafile: true,
  });

  return {
    backgroundInputs: Object.keys(result.metafile.inputs),
  };
}

describe("多站点 Manifest 与多语言文案", () => {
  const manifest = readJson<{
    permissions: string[];
    optional_permissions?: string[];
    host_permissions: string[];
    optional_host_permissions?: string[];
    content_scripts: Array<{ matches: string[]; js: string[]; all_frames?: boolean }>;
    sandbox?: { pages: string[] };
    content_security_policy?: { sandbox?: string; extension_pages?: string };
    web_accessible_resources: Array<{ resources: string[]; matches: string[] }>;
    action: { default_title: string };
  }>("apps/extension/public/manifest.json");

  it("apps/extension/public/manifest.json 显式声明桌面视频权限、按需剥离直播伴看宿主权限及最小 WAR 暴露面", () => {
    expect(manifest.host_permissions).toContain("https://www.bilibili.com/*");
    expect(manifest.host_permissions).toContain("https://space.bilibili.com/*");
    expect(manifest.host_permissions).toContain("https://www.youtube.com/*");
    expect(manifest.host_permissions).not.toContain("https://live.bilibili.com/*");
    expect(manifest.host_permissions).not.toContain("ws://127.0.0.1/*");
    expect(manifest.host_permissions).not.toContain("<all_urls>");
    expect(manifest.optional_host_permissions).toContain("<all_urls>");
    expect(manifest.host_permissions).not.toContain("https://*/*");
    expect(manifest.host_permissions).not.toContain("https://*.youtube.com/*");

    expect(manifest.content_scripts).toHaveLength(4);
    expect(manifest.content_scripts).toContainEqual({
      matches: ["https://space.bilibili.com/*"],
      js: ["entry/space-favorites.iife.js"],
      css: ["entry/styles/space-favorites.css"],
      run_at: "document_idle",
      all_frames: false
    });
    expect(manifest.content_scripts[0]?.matches).toContain("https://www.bilibili.com/bangumi/play/*");
    expect(manifest.content_scripts[0]?.matches).toContain("https://www.bilibili.com/cheese/play/*");
    expect(manifest.content_scripts[0]?.matches).toContain("https://www.bilibili.com/medialist/play/*");
    expect(manifest.content_scripts[0]?.matches).toContain("https://www.youtube.com/watch*");
    expect(manifest.content_scripts[0]?.matches).toContain("https://www.youtube.com/shorts/*");
    expect(manifest.content_scripts[0]?.matches).toContain("https://www.youtube.com/live/*");
    expect(manifest.content_scripts[0]?.js).toEqual(["entry/content-resident.iife.js"]);
    expect(manifest.content_scripts[2]).toEqual({
      matches: ["https://live.bilibili.com/*"],
      js: ["entry/live-volume-boost.iife.js"],
      run_at: "document_idle",
      all_frames: true
    });

    expect(manifest.sandbox).toEqual({
      pages: ["entry/widget-sandbox.html"],
    });
    expect(manifest.content_security_policy?.sandbox).toContain("sandbox allow-scripts");
    expect(manifest.content_security_policy?.sandbox).toContain("connect-src 'none'");
    expect(manifest.content_security_policy?.sandbox).not.toContain("allow-same-origin");

    expect(manifest.web_accessible_resources).toEqual([
      {
        resources: ["entry/chunks/pcm-capture-worklet.mjs"],
        matches: ["https://www.bilibili.com/*", "https://live.bilibili.com/*"],
      },
      {
        resources: ["entry/widget-sandbox.html"],
        matches: ["https://www.bilibili.com/*", "https://www.youtube.com/*"],
      },
    ]);
    expect(manifest.action.default_title).toBe("BiliScript｜视频文摘");
  });

  it("_locales/zh_CN/messages.json 保持 appName 不变且 appDesc 覆盖 B 站与 YouTube", () => {
    const messages = readJson<{
      appName: { message: string };
      appDesc: { message: string };
    }>("apps/extension/public/_locales/zh_CN/messages.json");

    expect(messages.appName.message).toBe("BiliScript｜B站视频文摘");
    expect(messages.appDesc.message).toContain("B 站");
    expect(messages.appDesc.message).toContain("YouTube");
  });

  it("Firefox 派生清单保留 YouTube 显式声明与直播音量增强脚本，并清空 WAR", () => {
    const derived = deriveFirefoxManifest(manifest, {
      presets: PRESETS,
      asrPresets: ASR_PROVIDER_PRESETS,
    });
    expect(derived.host_permissions).toContain("https://www.youtube.com/*");
    expect(derived.host_permissions).toContain("https://live.bilibili.com/*");
    expect(derived.content_scripts[0]?.matches).toContain("https://www.bilibili.com/bangumi/play/*");
    expect(derived.content_scripts[0]?.matches).toContain("https://www.bilibili.com/cheese/play/*");
    expect(derived.content_scripts[0]?.matches).toContain("https://www.bilibili.com/medialist/play/*");
    expect(derived.content_scripts[0]?.matches).toContain("https://www.youtube.com/watch*");
    expect(derived.content_scripts[0]?.matches).toContain("https://www.youtube.com/shorts/*");
    expect(derived.content_scripts[0]?.matches).toContain("https://www.youtube.com/live/*");
    expect(derived.content_scripts).toContainEqual({
      matches: ["https://live.bilibili.com/*"],
      js: ["entry/live-volume-boost.iife.js"],
      run_at: "document_idle",
      all_frames: true,
    });
    expect(derived.web_accessible_resources).toBeUndefined();
    expect(manifest.optional_permissions).toContain("downloads");
    expect(derived.optional_permissions).toContain("downloads");
    expect(manifest.permissions).not.toContain("downloads");
    expect(derived.permissions).not.toContain("downloads");
  });

  it("Chromium 与 Firefox 清单 host_permissions 均不得声明 googlevideo.com", () => {
    const findForbiddenGooglevideoHosts = (hosts: readonly string[] | undefined): string[] =>
      (hosts || []).filter((entry) => /googlevideo\.com/i.test(entry));

    const derived = deriveFirefoxManifest(manifest, {
      presets: PRESETS,
      asrPresets: ASR_PROVIDER_PRESETS,
    });
    const errorMessage =
      "manifest host_permissions 不得声明 googlevideo.com（SABR 须在主世界同源复用 WEB BotGuard 凭证）";

    expect(findForbiddenGooglevideoHosts(manifest.host_permissions), errorMessage).toEqual([]);
    expect(findForbiddenGooglevideoHosts(manifest.optional_host_permissions), errorMessage).toEqual([]);
    expect(findForbiddenGooglevideoHosts(derived.host_permissions), errorMessage).toEqual([]);
    expect(findForbiddenGooglevideoHosts(derived.optional_host_permissions), errorMessage).toEqual([]);

    expect(
      findForbiddenGooglevideoHosts(["https://www.youtube.com/*", "https://*.googlevideo.com/*"])
    ).toEqual(["https://*.googlevideo.com/*"]);
  });

  it("package.json 与 pnpm-workspace.yaml 禁止使用 ignoreGhsas 静默传递依赖公告", () => {
    const findIgnoredGhsaHits = (entries: Array<{ file: string; text: string }>): string[] =>
      entries.filter((entry) => /\bignoreGhsas\b/.test(entry.text)).map((entry) => entry.file);

    const errorMessage =
      "ignoreGhsas is disallowed; document unreachable advisories in pnpm-workspace.yaml or docs/rules/verification.md instead.";

    expect(
      findIgnoredGhsaHits([
        { file: "package.json", text: readText("package.json") },
        { file: "pnpm-workspace.yaml", text: readText("pnpm-workspace.yaml") },
      ]),
      errorMessage
    ).toEqual([]);

    expect(
      findIgnoredGhsaHits([
        { file: "pnpm-workspace.yaml", text: 'auditConfig:\n  ignoreGhsas:\n    - "GHSA-xxxx"\n' },
      ])
    ).toEqual(["pnpm-workspace.yaml"]);
  });
});

describe("常驻内容包与后台静态隔离守卫及发版预算接线", () => {
  it("message-handler 懒加载 agent-bridge/content，kick-subtitle-fetch 不导入 video-probe / host-selectors", () => {
    expect(ALL_GROUPS["g-subtitle"]?.entries).toContain("subtitle/fetcher.ts");
    expect(ALL_GROUPS["g-app"]?.entries).toContain("agent-bridge/content.ts");

    const messageHandlerText = readText("apps/extension/src/entry/message-handler.ts");
    expect(messageHandlerText).toContain('import("../agent-bridge/content.js")');
    expect(messageHandlerText).not.toMatch(/from\s+["'][^"']*agent-bridge\/content/);

    const kickText = readText("apps/extension/src/subtitle/kick-subtitle-fetch.ts");
    expect(kickText).not.toContain("video-probe");
    expect(kickText).not.toContain("host-selectors");
  });

  it("实包打包：经典常驻包不含 host-selectors / youtube/ 静态代码", async () => {
    const { residentText, residentInputs } = await buildResidentBundleForBudgetTest();

    expect(residentText).not.toContain(".bpx-player-container");
    expect(residentText).toContain("__BILISCRIPT_LOAD_CHUNK__");
    expect(residentInputs.some((input) => input.replace(/\\/g, "/").includes("apps/extension/src/youtube/"))).toBe(false);
  });

  it("background 静态打包不含 apps/extension/src/youtube/，subtitle/body 不直连 youtube/gateway，且 build.js 禁区清单已登记", async () => {
    const { backgroundInputs } = await buildBackgroundBundleForBudgetTest();
    const buildJsText = readText("scripts/build.js");
    const forbiddenBlock = buildJsText.slice(
      buildJsText.indexOf("BACKGROUND_FORBIDDEN_STATIC_SOURCES"),
      buildJsText.indexOf("function assertBackgroundStaticGraphSlim")
    );
    const bodyText = readText("apps/extension/src/subtitle/body.ts");

    expect(backgroundInputs.some((input) => input.replace(/\\/g, "/").includes("apps/extension/src/youtube/"))).toBe(false);
    expect(backgroundInputs.some((input) => input.replace(/\\/g, "/").endsWith("apps/extension/src/asr/pipeline.ts"))).toBe(false);
    expect(bodyText).not.toContain("youtube/gateway");
    expect(forbiddenBlock).toContain("youtube\\/");
    expect(forbiddenBlock).toContain("asr\\/pipeline\\.ts");
  });

  it("字节级预算默认仅提示、仅在发版或 --check-budget 下强校验", () => {
    expect(shouldEnforceSizeBudget([], {})).toBe(false);
    expect(shouldEnforceSizeBudget(["--check-budget"], {})).toBe(true);
    expect(shouldEnforceSizeBudget([], { BILISCRIPT_ENFORCE_SIZE_BUDGET: "1" })).toBe(true);
    expect(
      shouldEnforceSizeBudget(["--check-budget"], {
        BILISCRIPT_ENFORCE_SIZE_BUDGET: "1",
        BILISCRIPT_ALLOW_SIZE_OVERFLOW: "1",
      })
    ).toBe(false);

    const buildContentText = readText("scripts/build-content.js");
    const buildJsText = readText("scripts/build.js");
    const buildReleaseText = readText("scripts/build_release.py");

    expect(buildContentText).toContain("shouldEnforceSizeBudget");
    expect(buildJsText).toContain("shouldEnforceSizeBudget");
    expect(buildReleaseText).toContain('"--check-budget"');
    expect(buildReleaseText).toContain("assert_zip_budget");
  });
});
