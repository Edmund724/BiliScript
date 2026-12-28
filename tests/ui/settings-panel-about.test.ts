import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BILISCRIPT_VERSION } from "@biliscript/core/settings/version";
import { ABOUT_EXTERNAL_LINKS, BILISCRIPT_ABOUT_URLS } from "@biliscript/core/shared/about";
import {
  GITHUB_LATEST_RELEASE_API_URL,
  GITHUB_RELEASE_ACCEPT_HEADER,
  GITHUB_RELEASES_PAGE_URL
} from "@biliscript/core/shared/release-check";
import { fetchGitHubLatestRelease } from "../../apps/extension/src/entry/release-check.js";
import {
  buildExtensionUpgradePlan,
  formatExtensionDiagnosticInfo,
  resolveExtensionInstallChannel
} from "../../apps/extension/src/ui/settings/about-settings.js";
import { renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";
import { resetSettingsPanelState, waitForFast } from "../helpers/reset-settings-panel-state.js";
import { installSettingsPanelBus, type BusResponder } from "../helpers/settings-panel-bus.js";

beforeEach(() => {
  resetSettingsPanelState();
  vi.mocked(chrome.runtime.getManifest).mockReturnValue({
    version: BILISCRIPT_VERSION
  } as ReturnType<typeof chrome.runtime.getManifest>);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function mountAboutPage(overrides: Record<string, BusResponder> = {}): Promise<HTMLElement> {
  document.body.innerHTML = `
    <div id="biliscript-reading-view">
      <section id="biliscript-reading-settings-panel">
        <section class="biliscript-reading-settings-group biliscript-reading-settings-extension">
          <div id="biliscript-reading-settings-host"></div>
        </section>
      </section>
    </div>
  `;
  installSettingsPanelBus(overrides);
  await renderReaderSettingsPanel();
  const host = document.getElementById("biliscript-reading-settings-host")!;
  host.querySelector<HTMLButtonElement>("#openAboutSettingsBtn")!.click();
  return host;
}

describe("扩展设置页「关于 BiliScript」子页与更新检查", () => {
  it("渲染项目外链、默认收起的项目许可与第三方声明、常驻免责声明", async () => {
    const host = await mountAboutPage();
    const aboutView = host.querySelector<HTMLElement>("#biliscriptSettingsSubpageAbout")!;
    expect(aboutView.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>("#biliscriptSettingsTitle")?.textContent?.trim()).toBe("关于 BiliScript");
    expect(host.querySelector<HTMLElement>("#aboutVersionSummary")?.textContent?.trim()).toBe(`v${BILISCRIPT_VERSION}`);
    expect(host.querySelector<HTMLElement>("#aboutVersionValue")?.textContent?.trim()).toBe(`v${BILISCRIPT_VERSION}`);

    const linkEls = Array.from(aboutView.querySelectorAll<HTMLAnchorElement>("[data-about-link]"));
    expect(linkEls.map((el) => el.dataset.aboutLink)).toEqual(ABOUT_EXTERNAL_LINKS.map((item) => item.id));
    expect(linkEls.map((el) => el.getAttribute("href"))).toEqual(ABOUT_EXTERNAL_LINKS.map((item) => item.url));
    expect(linkEls.every((el) => el.target === "_blank" && el.rel.includes("noopener"))).toBe(true);

    const licenseToggle = host.querySelector<HTMLButtonElement>("#aboutLicenseToggle")!;
    const licenseBody = host.querySelector<HTMLElement>("#aboutLicenseBody")!;
    expect(licenseToggle.getAttribute("aria-expanded")).toBe("false");
    expect(licenseBody.getAttribute("data-expanded")).toBe("false");
    licenseToggle.click();
    expect(licenseToggle.getAttribute("aria-expanded")).toBe("true");
    expect(licenseBody.textContent).toContain("MITNC-1.0");
    expect(licenseBody.textContent).toContain("Bilibili-Obsidian-Clipper");
    expect(licenseBody.querySelector("#openThirdPartyNoticesBtn")?.textContent).toContain("第三方许可与声明");

    const sections = Array.from(aboutView.querySelectorAll<HTMLElement>("[data-settings-section]"));
    const lastSection = sections[sections.length - 1];
    expect(lastSection?.dataset.settingsSection).toBe("about-disclaimer");
    expect(lastSection?.hidden).toBe(false);
    expect(lastSection?.querySelector(".biliscript-collapsible-trigger")).toBeNull();
    expect(lastSection?.textContent).toContain("免责声明");
    expect(lastSection?.textContent).toContain("哔哩哔哩");
    expect(lastSection?.textContent).toContain("YouTube");
  });

  it("点击版本号一键复制环境诊断文本并展示临时已复制态", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true
    });

    const host = await mountAboutPage();
    const copyBtn = host.querySelector<HTMLButtonElement>("#aboutCopyVersionBtn")!;
    const valueEl = host.querySelector<HTMLElement>("#aboutVersionValue")!;
    copyBtn.click();

    await waitForFast(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(copyBtn.dataset.copied).toBe("true");
      expect(valueEl.textContent).toBe("已复制");
    });
    expect(writeText.mock.calls[0]?.[0]).toContain(`BiliScript v${BILISCRIPT_VERSION}`);
  });

  it("手动点击检查更新后正确渲染新版提示、已是最新与错误回退", async () => {
    let reply: unknown = {
      ok: true,
      status: 200,
      payload: {
        tag_name: "v9.9.0",
        name: "v9.9.0 — 全新关于页与手动更新检查",
        draft: false,
        prerelease: false,
        published_at: "2026-12-20T00:00:00Z",
        html_url: "https://github.com/Edmund724/BiliScript/releases/tag/v9.9.0"
      }
    };
    const host = await mountAboutPage({
      "check-update": () => reply
    });

    const checkBtn = host.querySelector<HTMLButtonElement>("#aboutCheckUpdateBtn")!;
    const feedback = host.querySelector<HTMLElement>("#aboutUpdateFeedback")!;
    expect(feedback.hidden).toBe(true);

    checkBtn.click();
    await waitForFast(() => {
      expect(feedback.hidden).toBe(false);
      expect(feedback.dataset.tone).toBe("update");
    });
    expect(feedback.textContent).toContain("发现新版本 v9.9.0");
    expect(feedback.textContent).toContain("全新关于页与手动更新检查");
    expect(feedback.querySelector("a")?.getAttribute("href")).toBe(
      "https://github.com/Edmund724/BiliScript/releases/tag/v9.9.0"
    );

    reply = {
      ok: true,
      status: 200,
      payload: {
        tag_name: `v${BILISCRIPT_VERSION}`,
        name: `v${BILISCRIPT_VERSION}`,
        draft: false,
        prerelease: false,
        published_at: "2026-12-10T00:00:00Z",
        html_url: GITHUB_RELEASES_PAGE_URL
      }
    };
    checkBtn.click();
    await waitForFast(() => {
      expect(feedback.dataset.tone).toBe("ok");
      expect(feedback.textContent).toContain(`已是最新版本（v${BILISCRIPT_VERSION}`);
    });

    reply = {
      ok: true,
      status: 403,
      rateLimitRemaining: "0",
      payload: null
    };
    checkBtn.click();
    await waitForFast(() => {
      expect(feedback.dataset.tone).toBe("neutral");
      expect(feedback.hidden).toBe(false);
      expect(checkBtn.textContent).toBe("重新检查");
    });
    expect(feedback.textContent).toContain("请求受限");
    expect(feedback.querySelector("a")?.getAttribute("href")).toBe(GITHUB_RELEASES_PAGE_URL);
  });

  it("按运行环境与 update_url 区分商店与手动解压升级方案", () => {
    expect(resolveExtensionInstallChannel({ isFirefox: true })).toBe("firefox");
    expect(
      resolveExtensionInstallChannel({
        isFirefox: false,
        updateUrl: "https://clients2.google.com/service/update2/crx"
      })
    ).toBe("chrome-store");
    expect(
      resolveExtensionInstallChannel({
        isFirefox: false,
        updateUrl: "https://edge.microsoft.com/extensionwebstorebase/v1/crx"
      })
    ).toBe("edge-store");
    expect(resolveExtensionInstallChannel({ isFirefox: false, updateUrl: "" })).toBe("sideload");

    const releaseUrl = "https://github.com/Edmund724/BiliScript/releases/tag/v3.0.0";
    const chromePlan = buildExtensionUpgradePlan(releaseUrl, {
      isFirefox: false,
      updateUrl: "https://clients2.google.com/service/update2/crx"
    });
    expect(chromePlan.actions[0]?.url).toBe(BILISCRIPT_ABOUT_URLS.chromeWebStore);
    expect(chromePlan.actions[1]?.url).toBe(releaseUrl);
    expect(chromePlan.note).toContain("商店");

    const sideloadPlan = buildExtensionUpgradePlan(releaseUrl, { isFirefox: false, updateUrl: "" });
    expect(sideloadPlan.actions).toHaveLength(1);
    expect(sideloadPlan.actions[0]?.url).toBe(releaseUrl);

    expect(
      formatExtensionDiagnosticInfo({
        version: "2.9.0",
        isFirefox: false,
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/135.0.0.0 Edg/135.0.0.0"
      })
    ).toBe("BiliScript v2.9.0 (Edge 135.0.0.0 / Windows)");
  });

  it("后台 fetchGitHubLatestRelease 仅发标准 CORS 公开 GET 并回传状态与限流头", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          tag_name: "v2.10.0",
          name: "v2.10.0 — 新版本"
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );

    const res = await fetchGitHubLatestRelease({
      fetchImpl: fetchMock as unknown as typeof fetch
    });

    expect(fetchMock).toHaveBeenCalledWith(
      GITHUB_LATEST_RELEASE_API_URL,
      expect.objectContaining({
        method: "GET",
        credentials: "omit",
        headers: { Accept: GITHUB_RELEASE_ACCEPT_HEADER }
      })
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.status).toBe(200);
      expect(res.payload).toEqual({
        tag_name: "v2.10.0",
        name: "v2.10.0 — 新版本"
      });
    }

    const limitedFetch = vi.fn().mockResolvedValue(
      new Response("rate limit", {
        status: 403,
        headers: { "x-ratelimit-remaining": "0" }
      })
    );
    const limited = await fetchGitHubLatestRelease({
      fetchImpl: limitedFetch as unknown as typeof fetch
    });
    expect(limited).toEqual({
      ok: true,
      status: 403,
      rateLimitRemaining: "0",
      payload: null
    });
  });
});
