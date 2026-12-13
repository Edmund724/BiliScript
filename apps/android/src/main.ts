import { mountReader } from "@biliscript/reader/reader/mount";
import "@biliscript/reader/styles/index.css";
import "./mobile.css";
import { createReaderClient } from "./host-adapters/client.js";
import { homePage } from "./pages/home.js";
import { settingsPage } from "./pages/settings.js";
import { onboarding, setupPage } from "./pages/setup.js";
import { dispatch, native, type Preferences } from "./plugins/reader.js";
import { createRouter } from "./router/index.js";

const app = document.getElementById("app")!;
const notice = document.createElement("div");
notice.setAttribute("role", "alert");
notice.hidden = true;
const message = document.createElement("span");
const dismiss = document.createElement("button");
dismiss.textContent = "关闭";
dismiss.onclick = () => { notice.hidden = true; };
notice.append(message, dismiss);
app.append(notice);

function report(error: unknown) {
  message.textContent = error instanceof Error ? error.message : "操作失败，请重试。";
  notice.hidden = false;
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
  const { push, back } = router;
  await native.addListener("back", () => {
    if (!notice.hidden) notice.hidden = true;
    else back();
  });
  const openAiSetup = () => push(setupPage(back));
  const openSettings = () => push(settingsPage(preferences, save, back, openAiSetup, report));

  async function open(input: string, replace = false) {
    const element = document.createElement("section");
    element.className = "mobile-reader";
    element.innerHTML = `<nav><button type="button">返回</button></nav>
      <div class="reader-root"><p role="status">正在打开视频…</p></div>`;
    element.querySelector("button")!.onclick = back;
    const root = element.querySelector<HTMLElement>(".reader-root")!;
    let session: ReturnType<typeof mountReader> | undefined;
    push({ element, dispose: () => session?.dispose() }, replace);
    try {
      const result = await dispatch("open", input);
      if (router.current() !== element) return;
      if (result.type === "load-error") throw new Error(result.error);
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
      session = mountReader(root, reader.client, result.clipKey, {
        openSettings, openAiSetup,
        supportsSeek: false,
        supportsNotes: false,
        supportsExport: false,
        supportsAsr: false
      });
    } catch (error) {
      if (router.current() !== element) return;
      back();
      report(error);
    }
  }

  const home = homePage(input => void open(input), openSettings);
  if (preferences.onboarded) push(home);
  else push(onboarding(async patch => {
    await save(patch);
    push(home, true);
  }, report));
}

void start().catch(report);
