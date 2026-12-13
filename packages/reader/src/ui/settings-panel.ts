import type { KnownSettings } from "@biliscript/core/settings/defaults";
import { DEFAULT_WEB_SEARCH_MAX_TOOL_CALLS, normalizeWebSearchMaxToolCalls } from "@biliscript/core/settings/search-mode";
import {
  normalizeAsrAutoFallback,
  normalizeDownloadFormat,
  normalizeSubtitleSegmentationStrategy
} from "@biliscript/core/settings/validators";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import type { DisposableContext } from "@biliscript/core/shared/typed-event-bus";
import type { ReaderClient } from "../host/session.js";
import { requirePanelElement } from "../shared/panel-element.js";
import { bindProviderSettings } from "./provider-settings-host.js";
import { bindResettableRangeSlider } from "./range-slider.js";
import { SETTINGS_PANEL_DOM_IDS as ids } from "./settings/dom-ids.js";
import { buildSingleSettingPatch, syncOverviewAutoGenerateAvailability } from "./settings/scalar-engine.js";
import {
  buildOverviewPreferencesHtml,
  buildSegmentationHtml,
  buildSubtitleExportHtml
} from "./settings/templates/content-pages.js";
import {
  buildAiPreferencesHtml,
  buildAsrPreferencesHtml,
  buildSearchPreferencesHtml
} from "./settings/templates/providers-pages.js";
import { initToggleSwitch, syncToggleSwitch } from "./toggle-switch.js";

const toggles = [
  "autoGenerateOverview", "overviewAiSummary", "overviewAiChapters", "overviewAiQuotes",
  "summaryIncludeComments", "summaryIncludeDanmaku", "enableCostGuard",
  "allowPaidSearchProviders", "includeDateInFilename", "includeTimestampInBody"
] as const;

function preferencesHtml(): string {
  return `
    <div class="biliscript-reading-settings-host">
      <details open><summary>AI 模型平台</summary>
        ${buildAiPreferencesHtml()}
      </details>
      <details><summary>语音转写</summary>
        ${buildAsrPreferencesHtml()}
      </details>
      <details><summary>联网搜索</summary>
        ${buildSearchPreferencesHtml(false)}
      </details>
      <details><summary>概览与对话</summary>
        ${buildOverviewPreferencesHtml()}
      </details>
      <details><summary>字幕与导出</summary>
        ${buildSegmentationHtml()}
        ${buildSubtitleExportHtml()}
      </details>
    </div>`;
}

export function mountSettingsPanel(
  root: HTMLElement,
  client: ReaderClient,
  session: DisposableContext,
  onSaved?: (changes: Partial<KnownSettings>) => void
): void {
  const status = root.ownerDocument.createElement("p");
  status.setAttribute("role", "status");
  status.textContent = "正在读取设置…";
  root.classList.add("biliscript-reader-preferences");
  root.replaceChildren(status);
  session.track(() => root.replaceChildren());

  function report(message: string): void {
    if (session.disposed) return;
    status.hidden = !message;
    status.textContent = message;
  }

  async function load(): Promise<void> {
    const settings = await client.host.getSettings().then(value => ({ ...value }));
    if (session.disposed) return;
    root.insertAdjacentHTML("beforeend", preferencesHtml());
    report("");

    async function save(changes: Partial<KnownSettings>): Promise<void> {
      if (session.disposed) return;
      report("");
      await client.host.saveSettings(changes);
      if (session.disposed) return;
      Object.assign(settings, changes);
      onSaved?.(changes);
    }

    bindProviderSettings(root, client, session, settings, save, report);

    const input = (id: string): HTMLInputElement => requirePanelElement<HTMLInputElement>(root, "#" + id);
    const overview = {
      autoGenerateOverview: input(ids.autoGenerateOverview),
      overviewAiSummary: input(ids.overviewAiSummary),
      overviewAiChapters: input(ids.overviewAiChapters),
      overviewAiQuotes: input(ids.overviewAiQuotes)
    };

    async function commit(control: HTMLInputElement | HTMLSelectElement, changes: Partial<KnownSettings>, rollback: () => void): Promise<void> {
      if (session.disposed || control.getAttribute("aria-busy") === "true") return;
      control.setAttribute("aria-busy", "true");
      control.disabled = true;
      try {
        await save(changes);
      } catch (error) {
        if (session.disposed) return;
        rollback();
        report(readErrorMessage(error, "设置保存失败，请重试"));
      } finally {
        control.removeAttribute("aria-busy");
        control.disabled = false;
        if (!session.disposed) syncOverviewAutoGenerateAvailability(overview);
      }
    }

    for (const key of toggles) {
      const control = input(ids[key]);
      control.checked = settings[key];
      initToggleSwitch(control);
      control.addEventListener("change", () => {
        void commit(control, buildSingleSettingPatch(key, control.checked), () => {
          control.checked = settings[key];
          syncToggleSwitch(control);
        });
      }, { signal: session.signal });
    }
    syncOverviewAutoGenerateAvailability(overview);

    function bindSelect<K extends "asrAutoFallback" | "downloadFormat" | "subtitleSegmentationStrategy">(
      key: K, normalize: (raw: unknown) => KnownSettings[K]
    ): void {
      const control = requirePanelElement<HTMLSelectElement>(root, "#" + ids[key]);
      control.value = normalize(settings[key]);
      control.addEventListener("change", () => {
        void commit(control, buildSingleSettingPatch(key, normalize(control.value)), () => {
          control.value = normalize(settings[key]);
        });
      }, { signal: session.signal });
    }
    bindSelect("asrAutoFallback", normalizeAsrAutoFallback);
    bindSelect("downloadFormat", normalizeDownloadFormat);
    bindSelect("subtitleSegmentationStrategy", normalizeSubtitleSegmentationStrategy);

    const range = input(ids.webSearchMaxToolCalls);
    const slider = bindResettableRangeSlider({
      input: range,
      badge: root.querySelector("#" + ids.webSearchMaxToolCallsValue),
      resetBtn: root.querySelector("#" + ids.webSearchMaxToolCallsResetBtn),
      defaultValue: DEFAULT_WEB_SEARCH_MAX_TOOL_CALLS,
      normalize: normalizeWebSearchMaxToolCalls,
      initialValue: settings.webSearchMaxToolCalls,
      onCommit: value => commit(range, { webSearchMaxToolCalls: value }, () => slider.setValue(settings.webSearchMaxToolCalls))
    });
  }

  void load().catch(error => {
    if (session.disposed) return;
    report(readErrorMessage(error, "设置读取失败，请重试"));
    const retry = root.ownerDocument.createElement("button");
    retry.type = "button";
    retry.textContent = "重新读取";
    retry.addEventListener("click", () => mountSettingsPanel(root, client, session, onSaved), { once: true, signal: session.signal });
    root.replaceChildren(status, retry);
  });
}
