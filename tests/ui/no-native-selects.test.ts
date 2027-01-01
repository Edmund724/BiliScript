// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { renderReaderSettingsPanel, openSettingsSection } from "../../apps/extension/src/ui/settings-panel.js";
import { installSettingsPanelBus } from "../helpers/settings-panel-bus.js";
import { resetSettingsPanelState } from "../helpers/reset-settings-panel-state.js";

function collectFiles(dir: string, extensions: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, extensions));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function toPosix(path: string): string {
  return path.split("\\").join("/");
}

function assertCustomSelect(select: HTMLSelectElement, scene: string): void {
  const wrapper = select.closest<HTMLElement>(".custom-select-wrapper");
  expect(wrapper, `${scene}仍有未接管的原生 select（${select.id || select.className}）`).not.toBeNull();
  expect(select.dataset.customSelectInitialized).toBe("1");
  expect(select.style.display).toBe("none");
  const trigger = wrapper!.querySelector<HTMLElement>(".custom-select-trigger");
  expect(trigger, `${scene}自定义下拉缺少 trigger`).not.toBeNull();
  expect(trigger!.getAttribute("aria-haspopup")).toBe("listbox");
}

describe("全扩展不出现原生下拉框", () => {
  beforeEach(() => {
    resetSettingsPanelState();
    installSettingsPanelBus();
  });

  it("设置抽屉各子页所有 select 都已被自定义下拉接管并隐藏原生控件", async () => {
    document.body.innerHTML = `
      <div id="biliscript-reading-view">
        <section id="biliscript-reading-settings-panel">
          <div id="biliscript-reading-settings-host"></div>
        </section>
      </div>`;
    await renderReaderSettingsPanel();
    await openSettingsSection("system");
    await openSettingsSection("asr");
    const host = document.getElementById("biliscript-reading-settings-host")!;
    const selects = [...host.querySelectorAll<HTMLSelectElement>("select")];
    expect(selects.length).toBeGreaterThan(0);
    for (const select of selects) {
      assertCustomSelect(select, "设置抽屉");
    }
  });

  it("源码中构造 select 的文件都在已接入自定义下拉的清单内", () => {
    const roots = ["apps/extension/src", "apps/extension/public", "packages/reader/src"];
    const selectPattern = /<select\b|\b(?:createElement|mk|row)\(\s*["']select["']/;
    const found = roots
      .flatMap((root) => collectFiles(join(process.cwd(), root), [".ts", ".html"]))
      .filter((file) => selectPattern.test(readFileSync(file, "utf8")))
      .map((file) => toPosix(relative(process.cwd(), file)))
      .sort();

    expect(found).toEqual([
      "apps/extension/public/onboarding.html",
      "apps/extension/src/reader/chat/collection-review.ts",
      "apps/extension/src/reader/subtitle/tab-ui.ts",
      "apps/extension/src/tts/editor.ts",
      "apps/extension/src/ui/agent-bridge-install-dialog.ts",
      "apps/extension/src/ui/agent-mcp-settings.ts",
      "apps/extension/src/ui/offline-asr-model-panel.ts",
      "apps/extension/src/workbench/workspace.ts",
      "packages/reader/src/ui/native-ui.ts",
      "packages/reader/src/ui/provider-editor-projection.ts",
      "packages/reader/src/ui/settings/templates/content-pages.ts",
      "packages/reader/src/ui/settings/templates/providers-pages.ts",
      "packages/reader/src/ui/settings/templates/system-pages.ts",
      "packages/reader/src/views/chat-batch-ui.ts",
      "packages/reader/src/views/collection-picker.ts"
    ]);
  });
});
