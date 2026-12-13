import { mountReader, type ReaderOptions } from "@biliscript/reader/reader/mount";
import "@biliscript/reader/styles/index.css";
import "./mobile.css";
import { createReaderClient } from "./host-adapters/client.js";
import { homePage } from "./pages/home.js";
import { settingsPage } from "./pages/settings.js";
import { onboarding, setupPage } from "./pages/setup.js";
import { dispatch, native, type Preferences, type ReaderTarget } from "./plugins/reader.js";
import { createRouter } from "./router/index.js";

const app = document.getElementById("app")!;
const notice = document.createElement("div");
notice.setAttribute("role", "alert");
notice.hidden = true;
const message = document.createElement("span");
const dismiss = document.createElement("button");
dismiss.textContent = "关闭";
notice.append(message, dismiss);
app.append(notice);

function report(error: unknown) {
  message.textContent = error instanceof Error ? error.message : "操作失败，请重试。";
  notice.hidden = false;
  const hide = () => {
    if (dismiss.onclick === hide) notice.hidden = true;
  };
  dismiss.onclick = hide;
  return hide;
}

async function start() {
  const preferences = await dispatch("getPreferences");
  const reader = await createReaderClient(preferences, report);
  const system = matchMedia("(prefers-color-scheme: dark)");
  function theme() {
    const { mode = "system", palette = "flyme" } = preferences;
    const root = document.documentElement;
    root.dataset.biliscriptReaderMode = "1";
    root.dataset.biliscriptReaderTheme = mode === "system" ? (system.matches ? "dark" : "light") : mode;
    root.dataset.biliscriptReaderPalette = palette;
    reader.updateTheme();
  }
  system.addEventListener("change", theme);
  theme();

  let saving = Promise.resolve();
  function save(patch: Preferences) {
    const next = saving.then(async () => {
      const value = { ...preferences, ...patch };
      await dispatch("savePreferences", value);
      Object.assign(preferences, value);
      theme();
    });
    saving = next.catch(() => {});
    return next;
  }

  const router = createRouter(app, report);
  const { push } = router;
  let refreshReader: (() => Promise<void>) | undefined;
  function back() {
    const previous = router.current();
    router.back();
    if (previous !== router.current() && router.current()?.classList.contains("mobile-reader")) {
      void refreshReader?.().catch(report);
    }
  }
  let external = false;
  await native.addListener("back", () => {
    if (!external && !notice.hidden) notice.hidden = true;
    else back();
  });
  const openAiSetup = () => push(setupPage(back));
  const openSettings = () => push(settingsPage(preferences, save, back, openAiSetup, report));

  async function open(input: string, replace = false, target?: ReaderTarget) {
    const element = document.createElement("section");
    element.className = "mobile-reader";
    element.innerHTML = `<nav><button type="button">返回</button></nav>
      <div class="reader-root"><p role="status">正在打开视频…</p></div>`;
    element.querySelector("button")!.onclick = back;
    const root = element.querySelector<HTMLElement>(".reader-root")!;
    let session: ReturnType<typeof mountReader> | undefined;
    push({
      element,
      back() {
        const close = root.querySelector<HTMLElement>(".confirm-dialog-cancel") ??
          root.querySelector<HTMLElement>("[data-reader-notes]:not([hidden]) [aria-label='关闭笔记']") ??
          root.querySelector<HTMLElement>(".chat-history-popover:not([hidden]) [aria-label='返回对话']");
        close?.click();
        return Boolean(close);
      },
      dispose() {
        refreshReader = undefined;
        session?.dispose();
      }
    }, replace);
    try {
      if (!input) throw new Error("没有找到视频，请重新分享 B 站链接或选中 BV 号、av 号。");
      const result = await dispatch("open", input);
      if (router.current() !== element) return;
      if (result.type === "load-error") throw new Error(result.error);
      if (target && target.clipKey !== result.clipKey) {
        throw new Error("视频或分 P 已变更，请在本地历史中重新选择视频。");
      }
      const { pages, clip } = result.snapshot;
      if (pages && pages.length > 1) {
        const selector = document.createElement("select");
        selector.setAttribute("aria-label", "选择分 P");
        pages.forEach(({ title, input }, i) => {
          const label = `P${i + 1} ${title}`.trim();
          selector.add(new Option(label, input, false, i + 1 === clip.pageIndex));
        });
        selector.onchange = () => void open(selector.value, true);
        element.querySelector("nav")!.append(selector);
      }
      const play = document.createElement("button");
      play.textContent = "在 B 站客户端打开";
      play.onclick = () => void reader.client.player.seek({ clipKey: result.clipKey }).catch(report);
      element.querySelector("nav")!.append(play);
      const options: ReaderOptions = {
        openSettings,
        async copyTimestamp(seconds: number) {
          if (!clip.url) throw new Error("缺少视频链接，请重新打开视频。");
          const url = new URL(clip.url);
          url.searchParams.set("t", String(seconds));
          try {
            await navigator.clipboard.writeText(url.href);
          } catch {
            throw new Error("时间链接复制失败，请在前台重新复制。");
          }
        },
        supportsHighlights: false,
        supportsExport: false
      };
      if (target?.kind) options.initialTab = target.kind === "asr" ? "subtitle" : target.kind;
      if (target?.conversationId) options.initialConversationId = target.conversationId;
      refreshReader = async () => {
        const ready = await reader.refreshSettings().catch(error => {
          report(error);
          return false;
        });
        if (router.current() !== element) return;
        if (session && ready === !options.openAiSetup) return;
        if (ready) delete options.openAiSetup;
        else options.openAiSetup = openAiSetup;
        if (session) await native.bind({ clipKey: result.clipKey });
        else session = mountReader(root, reader.client, result.clipKey, options);
      };
      await refreshReader();
    } catch (error) {
      if (router.current() !== element) return;
      if (external) {
        root.textContent = error instanceof Error ? error.message : "无法读取视频，请重新分享。";
        return;
      }
      back();
      report(error);
    }
  }

  await native.addListener("launch", launch => {
    notice.hidden = true;
    router.clear();
    const target = "clipKey" in launch ? launch : undefined;
    if (launch.input !== undefined && (!target || target.external)) {
      external = true;
      void open(launch.input, false, target);
      return;
    }
    external = false;
    const home = homePage(input => void open(input), openSettings);
    if (target) {
      push(home);
      void open(target.input, false, target);
    } else if (preferences.onboarded) push(home);
    else push(onboarding(async patch => {
      await save(patch);
      push(home, true);
    }, report));
  });
}

void start().catch(report);
