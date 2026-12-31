// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ASR_PROVIDER_PRESETS, PRESETS } from "@biliscript/core/settings/presets";
import {
  getEsbuildTarget,
  getTargetDefine,
  resolveTargetPlatform,
} from "../../scripts/build-guards.js";
import {
  FIREFOX_EXTENSION_PAGES_CSP,
  FIREFOX_GECKO_SETTINGS,
  LIVE_MATCH_PATTERN,
  deriveFirefoxManifest,
  extractOfficialHttpsHostPermissions,
  loadExtensionPresets,
} from "../../scripts/firefox-manifest.js";
import { findFirefoxSidePanelViolations } from "../../scripts/build.js";

const chromiumManifest = JSON.parse(readFileSync("apps/extension/public/manifest.json", "utf8")) as {
  minimum_chrome_version?: string;
  permissions: string[];
  optional_permissions?: string[];
  host_permissions: string[];
  background: { service_worker?: string; scripts?: string[]; type?: string };
  content_scripts: Array<{ matches: string[] }>;
  web_accessible_resources: Array<{ resources: string[]; matches: string[] }>;
};

function expectedOfficialHttpsOriginsFromPresets(): string[] {
  const urls: string[] = [];
  for (const preset of PRESETS) {
    if (preset.id === "custom") continue;
    urls.push(preset.baseUrl, ...Object.values(preset.protocolBaseUrls ?? {}));
  }
  for (const preset of ASR_PROVIDER_PRESETS) {
    if (preset.id === "custom") continue;
    urls.push(preset.baseUrl, ...(preset.extraPermissionOrigins ?? []));
  }
  const patterns = new Set<string>();
  for (const raw of urls) {
    if (!raw) continue;
    if (/^https:\/\/\*\.[^/\s?#]+\/\*$/i.test(raw)) {
      patterns.add(raw.toLowerCase());
      continue;
    }
    const parsed = new URL(raw);
    if (parsed.protocol === "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
      patterns.add(`${parsed.protocol}//${parsed.hostname}/*`);
    }
  }
  return [...patterns];
}

describe("Firefox Manifest 派生（scripts/firefox-manifest.js）", () => {
  it("合并 Chromium 常驻域与官方 HTTPS 预设及其附加子域权限", () => {
    const derived = deriveFirefoxManifest(chromiumManifest, {
      presets: PRESETS,
      asrPresets: ASR_PROVIDER_PRESETS,
    });

    const expectedPresetOrigins = expectedOfficialHttpsOriginsFromPresets();
    expect(expectedPresetOrigins).toHaveLength(23);
    for (const origin of expectedPresetOrigins) {
      expect(derived.host_permissions).toContain(origin);
    }

    expect(derived.host_permissions).toContain("https://www.youtube.com/*");
    expect(derived.host_permissions).toContain("https://api.groq.com/*");
    expect(derived.host_permissions).toContain("https://asr.tencentcloudapi.com/*");
    expect(derived.host_permissions).toContain("https://asr.cloud.tencent.com/*");
    expect(derived.host_permissions).toContain("https://*.oss-cn-beijing.aliyuncs.com/*");
    expect(derived.host_permissions).toContain("https://*.oss-cn-wulanchabu.aliyuncs.com/*");
    expect(derived.host_permissions).toContain("https://api.openai.com/*");
    expect(derived.host_permissions).toContain("https://member.bilibili.com/*");
    expect(derived.host_permissions).toContain("https://jssz-boss.biliapi.net/*");
    expect(derived.host_permissions).toContain("https://www.modelscope.cn/*");
    expect(derived.host_permissions).toContain("https://hf-mirror.com/*");
    expect(derived.host_permissions).toContain("https://huggingface.co/*");
    expect(derived.host_permissions).toContain("https://space.bilibili.com/*");
    expect(derived.host_permissions).toHaveLength(46);
    expect(new Set(derived.host_permissions).size).toBe(46);
    expect(new Set(derived.host_permissions)).toEqual(
      new Set([...chromiumManifest.host_permissions, LIVE_MATCH_PATTERN, ...expectedPresetOrigins])
    );
    expect(derived.host_permissions).toContain(LIVE_MATCH_PATTERN);
    expect(derived.host_permissions).not.toContain("https://discovery-api.intern-ai.org.cn/*");
    expect(derived.host_permissions).not.toContain("ws://127.0.0.1/*");
    const offlinePreset = ASR_PROVIDER_PRESETS.find((preset) => preset.type === "builtin-offline");
    expect(offlinePreset?.baseUrl).toBe("");
    expect(offlinePreset?.extraPermissionOrigins).toBeUndefined();
  });

  it("presets.ts 加载器与 Vitest 直接导入的官方预设完全一致", () => {
    const loaded = loadExtensionPresets();
    expect(extractOfficialHttpsHostPermissions(loaded.presets, loaded.asrPresets)).toEqual(
      extractOfficialHttpsHostPermissions(PRESETS, ASR_PROVIDER_PRESETS)
    );
  });

  it("排除 http://localhost*、custom 空串与宽泛通配符", () => {
    const derived = deriveFirefoxManifest(chromiumManifest, {
      presets: PRESETS,
      asrPresets: ASR_PROVIDER_PRESETS,
    });

    for (const pattern of derived.host_permissions) {
      expect(pattern).not.toBe("<all_urls>");
      expect(pattern).not.toBe("https://*/*");
      expect(pattern).not.toBe("http://*/*");
      expect(pattern).not.toBe("ws://*/*");
      expect(pattern).not.toBe("wss://*/*");
      expect(pattern).not.toMatch(/^http:\/\/localhost/);
    }
  });

  it("转换 background 为 scripts 数组，移除 minimum_chrome_version、offscreen、tts 与 sidePanel", () => {
    const snapshot = JSON.stringify(chromiumManifest);
    const derived = deriveFirefoxManifest(
      {
        ...chromiumManifest,
        side_panel: { default_path: "side-panel.html" },
      },
      {
        presets: PRESETS,
        asrPresets: ASR_PROVIDER_PRESETS,
      }
    );

    expect(chromiumManifest.permissions).toContain("sidePanel");
    expect("side_panel" in chromiumManifest).toBe(false);
    expect("minimum_chrome_version" in derived).toBe(false);
    expect("side_panel" in derived).toBe(false);
    expect(derived.background).toEqual({
      scripts: ["entry/background.js"],
      type: "module",
    });
    expect("service_worker" in derived.background).toBe(false);

    expect(derived.permissions).not.toContain("offscreen");
    expect(derived.permissions).not.toContain("tts");
    expect(derived.permissions).not.toContain("sidePanel");
    expect(derived.permissions).toEqual([
      "storage",
      "unlimitedStorage",
      "tabs",
      "activeTab",
      "contextMenus",
      "alarms",
      "scripting",
      "declarativeNetRequest",
    ]);

    expect(JSON.stringify(chromiumManifest)).toBe(snapshot);
  });

  it("Firefox 复用侧栏资源并使用 sidebar_action，禁止残留 Chromium 的侧栏权限和 API", () => {
    const derived = deriveFirefoxManifest(chromiumManifest, {
      presets: PRESETS,
      asrPresets: ASR_PROVIDER_PRESETS,
    });
    expect(
      findFirefoxSidePanelViolations({
        relativeFiles: ["side-panel.html", "entry/side-panel-entry.js", "entry/styles/side-panel.css"],
        manifest: derived,
        backgroundText: "const ok = true;",
      })
    ).toEqual([]);

    expect(
      findFirefoxSidePanelViolations({
        relativeFiles: ["manifest.json"],
        manifest: {
          ...derived,
          sidebar_action: undefined,
          permissions: [...derived.permissions, "sidePanel"],
          side_panel: { default_path: "side-panel.html" },
        },
        backgroundText: "chrome.sidePanel.open({ tabId: 1 });",
      })
    ).toEqual([
      "missing:side-panel.html",
      "missing:entry/side-panel-entry.js",
      "missing:entry/styles/side-panel.css",
      "manifest:sidebar_action",
      "manifest:permissions:sidePanel",
      "manifest:side_panel",
      "background:.sidePanel",
    ]);
  });

  it("注入 browser_specific_settings.gecko 合规字段且不声明 gecko_android", () => {
    const derived = deriveFirefoxManifest(chromiumManifest, {
      presets: PRESETS,
      asrPresets: ASR_PROVIDER_PRESETS,
    });

    expect(derived.browser_specific_settings).toEqual({
      gecko: {
        id: FIREFOX_GECKO_SETTINGS.id,
        strict_min_version: "153.0",
        data_collection_permissions: {
          required: ["websiteContent", "searchTerms", "authenticationInfo"],
          optional: ["technicalAndInteraction"],
        },
      },
    });
    expect(derived.browser_specific_settings.gecko.id).toBe("biliscript@edmund724.github.io");
    expect("gecko_android" in derived.browser_specific_settings).toBe(false);
  });

  it("沿用 Chromium 清单的 live.bilibili.com 音量增强内容脚本并清空 web_accessible_resources", () => {
    const derived = deriveFirefoxManifest(chromiumManifest, {
      presets: PRESETS,
      asrPresets: ASR_PROVIDER_PRESETS,
    });

    expect(derived.content_scripts).toEqual(chromiumManifest.content_scripts);
    const liveScripts = derived.content_scripts.filter((cs: { matches: string[] }) =>
      cs.matches.includes(LIVE_MATCH_PATTERN)
    );
    expect(liveScripts).toEqual([
      {
        matches: [LIVE_MATCH_PATTERN],
        js: ["entry/live-volume-boost.iife.js"],
        run_at: "document_idle",
        all_frames: true
      }
    ]);
    expect(derived.content_scripts).toHaveLength(4);
    expect(derived.web_accessible_resources).toBeUndefined();
    expect("sandbox" in derived).toBe(false);
    expect("sandbox" in derived.content_security_policy).toBe(false);
    expect(derived.content_scripts[0]?.matches).toContain("https://www.bilibili.com/list/*");
    expect(derived.content_scripts[0]?.matches).toContain("https://www.bilibili.com/festival/*");
    expect(derived.content_scripts[0]?.matches).toContain("https://www.youtube.com/watch*");
    expect(derived.content_scripts[1]).toMatchObject({
      matches: ["https://www.youtube.com/*"],
      js: ["entry/youtube-sabr-sniffer.main.js"],
      run_at: "document_start",
      world: "MAIN"
    });
  });

  it("Firefox 扩展页仅允许同源脚本和 WASM，模型下载源随双端清单常驻声明", () => {
    const chromiumCsp = (chromiumManifest as { content_security_policy?: { extension_pages?: string; sandbox?: string } })
      .content_security_policy;
    expect(chromiumCsp?.extension_pages).toBe("script-src 'self' 'wasm-unsafe-eval'; object-src 'self'");
    expect(chromiumCsp?.sandbox).toContain("sandbox allow-scripts");
    expect(chromiumManifest.host_permissions).toContain("https://www.modelscope.cn/*");
    expect(chromiumManifest.host_permissions).toContain("https://hf-mirror.com/*");
    expect(chromiumManifest.host_permissions).toContain("https://huggingface.co/*");

    const derived = deriveFirefoxManifest(chromiumManifest, {
      presets: PRESETS,
      asrPresets: ASR_PROVIDER_PRESETS,
    });

    expect(derived.content_security_policy).toEqual({
      extension_pages: FIREFOX_EXTENSION_PAGES_CSP,
    });
    expect(derived.content_security_policy.extension_pages).toBe("script-src 'self' 'wasm-unsafe-eval'");
    expect(
      (chromiumManifest as { cross_origin_opener_policy?: { value?: string } }).cross_origin_opener_policy
    ).toEqual({ value: "same-origin" });
    expect(
      (chromiumManifest as { cross_origin_embedder_policy?: { value?: string } }).cross_origin_embedder_policy
    ).toEqual({ value: "credentialless" });
    expect("cross_origin_opener_policy" in derived).toBe(false);
    expect("cross_origin_embedder_policy" in derived).toBe(false);
    expect(derived.host_permissions).toContain("https://www.modelscope.cn/*");
    expect(derived.host_permissions).toContain("https://huggingface.co/*");
  });

  it("双端清单仅在 optional_permissions 中声明 downloads，optional_host_permissions 声明 <all_urls>，常驻权限均不混入", () => {
    const derived = deriveFirefoxManifest(chromiumManifest, {
      presets: PRESETS,
      asrPresets: ASR_PROVIDER_PRESETS,
    });

    expect(chromiumManifest.optional_permissions).toContain("downloads");
    expect(derived.optional_permissions).toContain("downloads");
    expect(chromiumManifest.permissions).not.toContain("downloads");
    expect(derived.permissions).not.toContain("downloads");
    expect(
      (chromiumManifest as { optional_host_permissions?: string[] }).optional_host_permissions
    ).toContain("<all_urls>");
    expect(derived.optional_host_permissions).toContain("<all_urls>");
    expect(chromiumManifest.host_permissions).not.toContain("<all_urls>");
    expect(derived.host_permissions).not.toContain("<all_urls>");
  });
});

describe("构建目标解析（scripts/build-guards.js）", () => {
  it("默认解析为 chromium / chrome120，--target=firefox 解析为 firefox / firefox153", () => {
    expect(resolveTargetPlatform(["node", "scripts/build.js"])).toBe("chromium");
    expect(resolveTargetPlatform(["node", "scripts/build.js", "--target=firefox"])).toBe("firefox");
    expect(getEsbuildTarget("chromium")).toBe("chrome120");
    expect(getEsbuildTarget("firefox")).toBe("firefox153");
    expect(getTargetDefine("chromium")).toEqual({ __BILISCRIPT_TARGET__: '"chromium"' });
    const firefox = deriveFirefoxManifest(chromiumManifest);
    const shortcut = firefox.commands?.["toggle-reader"]?.suggested_key.default;
    expect(shortcut).toBe("Alt+R");
    expect(getTargetDefine("firefox")).toEqual({
      __BILISCRIPT_TARGET__: '"firefox"',
      __BILISCRIPT_READER_SHORTCUT__: JSON.stringify(shortcut)
    });
    expect(() => resolveTargetPlatform(["node", "scripts/build.js", "--target=safari"])).toThrow();
    expect(() => getTargetDefine("safari")).toThrow();
  });
});
