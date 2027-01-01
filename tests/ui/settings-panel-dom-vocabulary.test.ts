import { beforeEach, describe, expect, it } from "vitest";
import { installSettingsPanelBus } from "../helpers/settings-panel-bus.js";
import {
  buildSettingsHtml,
  SETTINGS_PANEL_DOM_IDS
} from "../../apps/extension/src/ui/settings-panel-html.js";
import { renderReaderSettingsPanel } from "../../apps/extension/src/ui/settings-panel.js";
import { resetSettingsPanelState } from "../helpers/reset-settings-panel-state.js";
import { NOTE_TEMPLATE_VARIABLES_HELP } from "@biliscript/core/notes/template-defaults";

beforeEach(() => {
  resetSettingsPanelState();
});

function declaredIds(): string[] {
  return Object.values(SETTINGS_PANEL_DOM_IDS);
}

function hostIds(host: HTMLElement): (string | null)[] {
  return declaredIds().map((id) => host.querySelector(`#${id}`)?.id ?? null);
}

async function mountAndRecordCollectorReads(): Promise<{
  host: HTMLElement;
  readIds: Set<string>;
  classSelectors: string[];
}> {
  document.body.innerHTML = '<div id="biliscript-reading-settings-host"></div>';
  const host = document.getElementById("biliscript-reading-settings-host")!;
  const readIds = new Set<string>();
  const classSelectors: string[] = [];
  const querySelector = host.querySelector.bind(host);
  const querySelectorAll = host.querySelectorAll.bind(host);
  const origGetElementById = document.getElementById.bind(document);
  host.querySelector = ((selector: string) => {
    if (typeof selector === "string" && selector.startsWith("#")) {
      readIds.add(selector.slice(1));
    }
    return querySelector(selector);
  }) as typeof host.querySelector;
  host.querySelectorAll = ((selector: string) => {
    if (typeof selector === "string") {
      classSelectors.push(selector);
    }
    return querySelectorAll(selector);
  }) as typeof host.querySelectorAll;
  document.getElementById = ((id: string) => {
    const el = origGetElementById(id);
    if (el && el !== host && host.contains(el)) {
      readIds.add(id);
    }
    return el;
  }) as typeof document.getElementById;

  try {
    installSettingsPanelBus();
    await renderReaderSettingsPanel();
    expect(host.dataset.biliscriptSettingsRendered).toBe("1");
    return { host, readIds, classSelectors };
  } finally {
    document.getElementById = origGetElementById;
  }
}

describe("设置抽屉 DOM 词汇表：声明表 ↔ 模板", () => {
  it("设置项与声明表一致，提示引用有效，包含 SVG 在内的所有 id 唯一", () => {
    const declared = declaredIds();
    const host = document.createElement("div");
    host.innerHTML = buildSettingsHtml();
    const rendered = Array.from(host.querySelectorAll("[id]"), el => el.id);
    const settings = Array.from(host.querySelectorAll("[id]:not(svg mask)"), el => el.id);
    const hint = `${SETTINGS_PANEL_DOM_IDS.summaryIncludeDanmaku}Hint`;
    const sendHint = `${SETTINGS_PANEL_DOM_IDS.chatSendOnEnter}Hint`;
    const followUpHint = `${SETTINGS_PANEL_DOM_IDS.chatFollowUpMode}Hint`;
    const fallbackHint = `${SETTINGS_PANEL_DOM_IDS.aiRateLimitFallback}Hint`;
    const generalChatHint = `${SETTINGS_PANEL_DOM_IDS.generalChatMode}Hint`;

    expect(new Set(settings)).toEqual(new Set([...declared, hint, sendHint, followUpHint, fallbackHint, generalChatHint]));
    expect(host.querySelector("#generalChatMode")?.getAttribute("aria-describedby")).toBe(generalChatHint);
    expect(host.querySelector("#aiRateLimitFallback")?.getAttribute("aria-describedby")).toBe(fallbackHint);
    expect(host.querySelector("#chatFollowUpMode")?.getAttribute("aria-describedby")).toBe(followUpHint);
    expect(host.querySelector("#summaryIncludeDanmaku")?.getAttribute("aria-describedby")).toBe(hint);
    expect(host.querySelector("#chatSendOnEnter")?.getAttribute("aria-describedby")).toBe(sendHint);
    expect(host.querySelector("#ocrEnabled")?.getAttribute("aria-describedby")).toBe(SETTINGS_PANEL_DOM_IDS.ocrHint);
    expect(host.querySelector("#configBackupIncludeSecrets")?.getAttribute("aria-describedby"))
      .toBe(SETTINGS_PANEL_DOM_IDS.configBackupSecretsWarning);
    expect(rendered).toHaveLength(new Set(rendered).size);
    expect(declared).toHaveLength(new Set(declared).size);
  });

  it("label 的 for= 目标落在声明表内（指向同一份词汇表）", () => {
    const declared = new Set(declaredIds());
    const targets = [...buildSettingsHtml().matchAll(/\bfor="([^"]+)"/g)].map((match) => match[1]);

    expect(targets.length).toBeGreaterThan(0);
    targets.forEach((target) => {
      expect(declared.has(target), `for="${target}" 不在 id 词汇表里`).toBe(true);
    });
  });

  it("笔记导出模板可用变量列表与 NOTE_TEMPLATE_VARIABLES_HELP 保持一致并包含 {{videoId}} 与 {{site}}", () => {
    const host = document.createElement("div");
    host.innerHTML = buildSettingsHtml();
    const renderedVars = Array.from(
      host.querySelectorAll(".biliscript-note-template-vars code")
    ).map((el) => el.textContent?.trim());

    expect(renderedVars).toContain("{{videoId}}");
    expect(renderedVars).toContain("{{site}}");
    expect(renderedVars).toEqual(NOTE_TEMPLATE_VARIABLES_HELP.split(" "));
  });
});

describe("设置抽屉 DOM 词汇表：收集器读取的 id", () => {
  it("收集器读取除静态标题和提示外的声明项，模板包含全部声明项", async () => {
    const { host, readIds } = await mountAndRecordCollectorReads();
    const declared = declaredIds();

    const staticIds = new Set<string>([
      SETTINGS_PANEL_DOM_IDS.subtitleRecognitionLabel,
      SETTINGS_PANEL_DOM_IDS.systemHubLabel,
      SETTINGS_PANEL_DOM_IDS.configBackupSecretsWarning
    ]);
    const collected = declared.filter(id => !staticIds.has(id));
    expect([...readIds].sort()).toEqual(collected.sort());
    expect(hostIds(host)).toEqual(declared);
    expect([...readIds].filter((id) => id.includes("."))).toEqual([]);
  });
});
