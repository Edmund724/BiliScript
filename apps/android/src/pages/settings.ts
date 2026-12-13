import { dispatch, type Preferences } from "../plugins/reader.js";

export function settingsPage(
  preferences: Preferences,
  save: (patch: Preferences) => Promise<void>,
  back: () => void,
  openAiSetup: () => void,
  report: (error: unknown) => void
) {
  const element = document.createElement("section");
  element.className = "mobile-page";
  element.innerHTML = `
    <nav><button type="button">返回</button><h1>设置</h1></nav>
    <label>明暗模式<select name="mode">
      <option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option>
    </select></label>
    <label>外观<select name="palette">
      <option value="flyme">Flyme</option><option value="editorial">Editorial</option>
    </select></label>
    <button type="button" data-setup>模型、密钥与配置导入</button>
    <div class="mobile-row"><output>正在读取缓存…</output><button type="button" data-clear>清空缓存</button></div>`;
  element.querySelector("button")!.onclick = back;
  element.querySelector<HTMLButtonElement>("[data-setup]")!.onclick = openAiSetup;
  const mode = element.querySelector<HTMLSelectElement>("[name=mode]")!;
  const palette = element.querySelector<HTMLSelectElement>("[name=palette]")!;
  function refresh() {
    mode.value = preferences.mode ?? "system";
    palette.value = preferences.palette ?? "flyme";
  }
  refresh();
  mode.onchange = palette.onchange = () => {
    const patch: Preferences = {
      mode: mode.value === "dark" || mode.value === "light" ? mode.value : "system",
      palette: palette.value === "editorial" ? "editorial" : "flyme"
    };
    void save(patch).catch(error => {
      refresh();
      report(error);
    });
  };
  const clear = element.querySelector<HTMLButtonElement>("[data-clear]")!;
  const output = element.querySelector("output")!;
  async function updateCache(remove: boolean) {
    if (clear.disabled) return;
    clear.disabled = true;
    clear.ariaBusy = "true";
    try {
      if (remove) await dispatch("clearCache");
      const bytes = await dispatch("cacheBytes");
      const size = bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2
        ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
      output.textContent = `缓存 ${size}`;
    } catch (error) {
      output.textContent = "无法读取缓存";
      report(error);
    } finally {
      clear.disabled = false;
      clear.ariaBusy = "false";
    }
  }
  clear.onclick = () => void updateCache(true);
  void updateCache(false);
  return { element };
}
