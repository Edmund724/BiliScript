import { READING_FONT, type ReadingFontState } from "@biliscript/core/shared/reading-font";
import { requestProviderOriginsViaBackground } from "../../core/host-permissions.js";
import { consumeRuntimeLastError, sendRuntimeMessage } from "../../shared/messaging.js";
import type { ReadingFontMessage } from "../../shared/messaging-protocol.js";
import { READING_FONT_PROGRESS_PORT, watchReadingFont } from "../../shared/reading-font.js";
import type { SettingsElements } from "./elements.js";
import { bindSettingsSegments } from "./scalar-engine.js";

export function bindReadingFontSettings(elements: SettingsElements): () => void {
  const {
    readerFontFamily: family, readerFontDetails: details, readerFontStatus: status,
    readerFontPreview: preview, readerFontSample: sample, readerFontLicense: license,
    readerFontDownload: download, readerFontDelete: remove
  } = elements;
  const sizes = preview.querySelectorAll<HTMLButtonElement>("button[data-size]");
  const miSans = family.querySelector<HTMLButtonElement>('[data-value="misans"]');
  const downloadLabel = download.textContent;
  let installed: ReadingFontState = "system";
  let previewing = false;
  let pending: ReadingFontMessage["action"] | null = null;
  let progressPort: chrome.runtime.Port | null = null;

  function watchProgress(): void {
    const port = chrome.runtime.connect({ name: READING_FONT_PROGRESS_PORT });
    progressPort = port;
    download.textContent = "下载中 0%";
    port.onMessage.addListener(percent => {
      if (port !== progressPort || typeof percent !== "number" || !Number.isInteger(percent) || percent < 0 || percent > 100) return;
      download.textContent = percent === 100 ? "校验中" : `下载中 ${percent}%`;
    });
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      if (port === progressPort) download.textContent = "正在下载…";
    });
  }

  function stopProgress(): void {
    progressPort?.disconnect();
    progressPort = null;
  }

  function render(): void {
    syncChoice(installed === "misans" ? "misans" : "system", pending !== null && pending !== "preview");
    details.hidden = !previewing && installed === "system";
    preview.hidden = !previewing;
    download.hidden = !previewing;
    remove.hidden = installed === "system";
    download.disabled = remove.disabled = license.disabled = pending !== null;
    download.setAttribute("aria-busy", String(pending === "download"));
    if (installed === "system") {
      miSans?.setAttribute("aria-controls", details.id);
      miSans?.setAttribute("aria-expanded", String(previewing));
    } else {
      miSans?.removeAttribute("aria-controls");
      miSans?.removeAttribute("aria-expanded");
    }
  }

  function feedback(text: string): void {
    status.textContent = text;
    status.hidden = !text;
  }

  async function run(action: Exclude<ReadingFontMessage["action"], "read">): Promise<void> {
    if (pending) return;
    pending = action;
    feedback("");
    render();
    try {
      if (action === "download") {
        download.textContent = "等待授权…";
        const permission = await requestProviderOriginsViaBackground([READING_FONT.url]);
        if (!permission.ok) {
          feedback("未获小米官网访问权限，请重试并允许访问。");
          return;
        }
        watchProgress();
      }
      const response = await sendRuntimeMessage({ type: "reading-font", action });
      if (!response.ok) {
        feedback(response.error || "阅读字体设置失败，请重试。");
        return;
      }
      if (action === "preview") {
        if (!response.sample15 || !response.sample20) {
          feedback("MiSans 样张加载失败，请重新打开预览。");
          return;
        }
        sample.style.setProperty("--sample-15", `url(data:image/webp;base64,${response.sample15})`);
        sample.style.setProperty("--sample-20", `url(data:image/webp;base64,${response.sample20})`);
      } else if (action !== "license") {
        installed = response.state;
        previewing = false;
      }
    } catch {
      feedback("无法连接扩展后台，请刷新页面后重试。");
    } finally {
      stopProgress();
      pending = null;
      download.textContent = action === "download" && !status.hidden ? "重试下载" : downloadLabel;
      render();
    }
  }

  const syncChoice = bindSettingsSegments(family, value => {
    if (pending) return;
    feedback("");
    if (installed === "system") {
      previewing = value === "misans" && !previewing;
      render();
      if (previewing && !sample.style.getPropertyValue("--sample-15")) void run("preview");
      return;
    }
    if (value === "system" && installed === "misans") void run("disable");
    if (value === "misans" && installed === "disabled") void run("enable");
  });

  for (const button of sizes) {
    button.addEventListener("click", () => {
      for (const size of sizes) size.setAttribute("aria-pressed", String(size === button));
      sample.dataset.size = button.dataset.size;
    });
  }
  download.addEventListener("click", event => {
    if (event.isTrusted) void run("download");
  });
  remove.addEventListener("click", event => {
    if (event.isTrusted) void run("delete");
  });
  license.addEventListener("click", event => {
    if (event.isTrusted) void run("license");
  });
  const unwatch = watchReadingFont(value => {
    installed = value;
    previewing = false;
    render();
  });
  return () => {
    stopProgress();
    unwatch();
  };
}
