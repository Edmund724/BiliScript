import { dispatch } from "../plugins/reader.js";
import { historySection } from "./home-history.js";
import "./home.css";

declare module "../plugins/reader.js" {
  interface Commands {
    pasteVideo(): Promise<string>;
  }
}

export function homePage(open: (input: string) => void, openSettings: () => void) {
  const element = document.createElement("section");
  element.className = "mobile-page mobile-home";
  element.innerHTML = `
    <nav><h1>BiliScript</h1><button type="button">设置</button></nav>
    <form>
      <label for="video">B 站视频、番剧或课堂</label>
      <input id="video" required type="text" autocapitalize="none" autocomplete="off"
        placeholder="输入链接、BV 号或 av 号" enterkeyhint="go">
      <div class="home-actions">
        <button type="button">粘贴并打开</button>
        <button class="primary" type="submit">打开伴读</button>
      </div>
      <output role="alert" hidden></output>
    </form>`;
  element.querySelector("button")!.onclick = openSettings;
  const input = element.querySelector("input")!;
  const form = element.querySelector("form")!;
  const alert = form.querySelector("output")!;
  const paste = form.querySelector("button")!;
  form.onsubmit = event => {
    event.preventDefault();
    alert.hidden = true;
    const value = input.value.trim();
    if (value) open(value);
    else input.focus();
  };
  paste.onclick = async () => {
    if (paste.disabled) return;
    paste.disabled = true;
    paste.ariaBusy = "true";
    alert.hidden = true;
    try {
      const value = await dispatch("pasteVideo");
      if (!element.hidden && element.isConnected) {
        input.value = value;
        open(value);
      }
    } catch (error) {
      alert.textContent = error instanceof Error ? error.message : "无法读取剪贴板，请手动输入视频链接。";
      alert.hidden = false;
    } finally {
      paste.disabled = false;
      paste.ariaBusy = "false";
    }
  };

  const history = historySection(open);
  element.append(history.element);
  const observer = new MutationObserver(() => {
    if (!element.hidden) void history.refresh();
  });
  observer.observe(element, { attributes: true, attributeFilter: ["hidden"] });
  void history.refresh();
  return { element, dispose: () => observer.disconnect() };
}
