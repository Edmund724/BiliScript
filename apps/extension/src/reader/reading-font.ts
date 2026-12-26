import { base64ToBytes } from "@biliscript/core/shared/bytes";
import { getActiveReaderDocument, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { showPanelToast } from "@biliscript/reader/ui/panel-toast";
import type { DisposableContext } from "../shared/disposable-context.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { watchReadingFont } from "../shared/reading-font.js";

const CHINESE_RANGE = "U+2014,U+2018-2019,U+201C-201D,U+2026,U+2E80-303F,U+31C0-31EF,U+3400-9FFF,U+F900-FAFF,U+FE10-FE1F,U+FE30-FE4F,U+FF01-FF0F,U+FF1A-FF20,U+FF3B-FF40,U+FF5B-FF60,U+20000-323AF";

export function bindReadingFont(view: HTMLElement, scope: DisposableContext): void {
  let generation = 0;
  let faces: FontFace[] = [];
  let host = getActiveReaderDocument();

  function clear(): void {
    generation++;
    for (const face of faces) host.fonts.delete(face);
    faces = [];
    delete view.dataset.biliscriptReadingFont;
  }

  async function load(current: number): Promise<void> {
    const response = await sendRuntimeMessage({ type: "reading-font", action: "read" });
    if (generation !== current) return;
    if (!response.ok || !response.data) throw new Error("MiSans 不可用");
    const bytes = base64ToBytes(response.data);
    const readingWeights = ["330", "520"];
    const loaded = await Promise.all(readingWeights.map(weight =>
      new FontFace("BiliScript MiSans", bytes, { weight, unicodeRange: CHINESE_RANGE }).load()
    ));
    if (generation !== current) return;
    for (const face of loaded) host.fonts.add(face);
    faces = loaded;
    view.dataset.biliscriptReadingFont = "misans";
  }

  scope.track(clear);
  scope.track(onActiveHostChange(({ doc }) => {
    for (const face of faces) {
      host.fonts.delete(face);
      doc.fonts.add(face);
    }
    host = doc;
  }));
  scope.track(watchReadingFont(state => {
    clear();
    if (state !== "misans") return;
    const current = generation;
    void load(current).catch(() => {
      if (generation !== current) return;
      showPanelToast("MiSans 加载失败，已使用系统字体。请在外观中重新下载。", 4000);
    });
  }));
}
