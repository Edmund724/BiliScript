import { afterEach, describe, expect, it } from "vitest";
import { renderProviderLogoSvg, resolveProviderLogoId } from "@biliscript/reader/ui/provider-logo";
import { initCustomSelect } from "@biliscript/reader/ui/custom-select";
import { renderProviderModelSelect } from "@biliscript/reader/ui/settings/model-selects";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("provider logos", () => {
  it("resolves provider aliases to the shared Android logo set", () => {
    expect(resolveProviderLogoId("moonshot")).toBe("kimi");
    expect(resolveProviderLogoId("deepseek-asr")).toBe("deepseek");
    expect(resolveProviderLogoId("siliconflow-sensevoice")).toBe("siliconcloud");
    expect(resolveProviderLogoId("bilibili-index-translate")).toBe("bilibiliindex");
    expect(resolveProviderLogoId("bcut-asr")).toBe("bilibili");
    expect(resolveProviderLogoId("mimo")).toBe("xiaomimimo");
    expect(resolveProviderLogoId("sambert")).toBe("qwen");
    expect(resolveProviderLogoId("azure")).toBe("azure");
    expect(resolveProviderLogoId("builtin-offline-sensevoice")).toBe("qwen");
    expect(resolveProviderLogoId("local-whisper")).toBe("openai");
    expect(resolveProviderLogoId("chrome-builtin-translator")).toBe("chrome");
    expect(resolveProviderLogoId("moss-live")).toBe("moss");
    expect(resolveProviderLogoId("tavily")).toBe("tavily");
    expect(resolveProviderLogoId("exa")).toBe("exa");
    expect(resolveProviderLogoId("firecrawl")).toBe("firecrawl");
    expect(resolveProviderLogoId("custom")).toBeNull();
  });

  it("renders logos for non-LLM platform presets without falling back", () => {
    for (const presetId of [
      "mimo",
      "sambert",
      "azure",
      "gemini",
      "openai",
      "tavily",
      "exa",
      "firecrawl",
      "moss-live",
      "chrome-builtin-translator"
    ]) {
      const svg = renderProviderLogoSvg(presetId);
      expect(svg).not.toContain("provider-logo-fallback");
      expect(svg).toContain("provider-logo-svg");
    }
  });

  it("renders colored brand marks and a fallback globe for unknown presets", () => {
    const deepseek = renderProviderLogoSvg("deepseek");
    expect(deepseek).toContain('fill="#4D6BFE"');
    expect(deepseek).not.toContain("provider-logo-fallback");

    const gemini = renderProviderLogoSvg("gemini");
    expect(gemini).toContain("linearGradient");
    expect(gemini).not.toBe(renderProviderLogoSvg("gemini"));

    const fallback = renderProviderLogoSvg("custom");
    expect(fallback).toContain("provider-logo-fallback");
  });

  it("renders provider logos inside custom select option rows", () => {
    document.body.innerHTML =
      '<div id="biliscript-reading-view"><label for="model">Model</label>' +
      '<select id="model"><option value="p1" data-provider-logo="deepseek">DeepSeek/chat</option></select></div>';
    const select = document.getElementById("model") as HTMLSelectElement;
    initCustomSelect(select);
    const option = document.querySelector<HTMLElement>(".custom-select-option")!;
    expect(option.classList.contains("has-icon")).toBe(true);
    expect(option.textContent).toBe("DeepSeek/chat");
    expect(option.querySelector(".custom-select-option-icon .provider-logo-svg path")?.getAttribute("fill")).toBe(
      "#4D6BFE"
    );
  });

  it("attaches the provider preset logo to grouped model options", () => {
    document.body.innerHTML = '<div id="biliscript-reading-view"><select id="models"></select></div>';
    const select = document.getElementById("models") as HTMLSelectElement;
    renderProviderModelSelect(
      select,
      [
        { id: "p1", presetId: "moonshot", name: "Kimi", models: ["k2"], enabled: true },
        { id: "p2", presetId: "custom", name: "Custom", models: ["m1"], enabled: true }
      ],
      "p1",
      "k2"
    );
    const options = [...document.querySelectorAll<HTMLElement>(".custom-select-option")];
    expect(options).toHaveLength(2);
    expect(options[0].querySelector('path[fill="#1783FF"]')).not.toBeNull();
    expect(options[1].querySelector(".provider-logo-fallback")).not.toBeNull();
  });
});
