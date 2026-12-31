import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import {
  DEFAULT_DIST, REPO_ROOT, artifactDir, attachPage, log, screenshot, withBrowser, writeEvidence
} from "../harness.mjs";

const output = artifactDir("scenarios/subtitle-contrast");
const css = ["tokens-primitive", "reader", "reader-gate", "bilingual-subtitles"]
  .map(name => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", name + ".css"), "utf8"))
  .join("\n");
const { outputFiles } = await build({
  stdin: {
    resolveDir: REPO_ROOT,
    contents: `
      import { state, clipState } from "@biliscript/reader/state/page-state";
      import { getReadingSubtitleItems } from "@biliscript/reader/subtitle/items";
      import { buildReadingSubtitleItemHtml } from "@biliscript/reader/views/batched-render";
      import { createSubtitleSearch } from "@biliscript/reader/views/subtitle-search";

      const list = document.querySelector(".biliscript-reading-subtitle");
      state.setSettings({ ...state.settings, bilingualSubtitles: true });
      clipState.setSubtitleBody([
        { from: 72, to: 76, content: "早晨的光线比正午的光线柔和。" },
        { from: 76, to: 80, content: "换个方向，光线就变了。" },
        { from: 80, to: 84, content: "逆光时要注意光线的角度。" },
        { from: 610, to: 614, content: "把光线引向画面中央。" }
      ]);
      clipState.applySecondarySubtitle({ id: "en", url: "", body: [
        { from: 76, to: 80, content: "光线 (light) changes with direction." }
      ] });
      list.innerHTML = getReadingSubtitleItems().map(item => buildReadingSubtitleItemHtml(item, list.dataset.hours === "true")).join("");
      list.children[2].classList.add("is-note-highlighted");
      list.children[2].insertAdjacentHTML("beforeend", '<button class="biliscript-reading-note-badge">笔记</button>');
      createSubtitleSearch({
        getSearchInput: () => document.querySelector("input"),
        getSubtitleList: () => list
      }).refresh({ scroll: false });
    `
  },
  bundle: true,
  write: false,
  platform: "browser"
});

async function measure(background) {
  document.body.style.webkitTextFillColor = "";
  const image = new Image();
  image.src = "data:image/png;base64," + background;
  await image.decode();
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0);
  const luminance = (x, y) => {
    const [r, g, b] = Array.from(ctx.getImageData(x, y, 1, 1).data, byte => byte / 255)
      .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = el => {
    const box = el.getClientRects()[0];
    const x = Math.floor(box.left + box.width / 2);
    const y = Math.floor(box.top + box.height / 2);
    const bg = luminance(x, y);
    ctx.fillStyle = getComputedStyle(el).color;
    ctx.fillRect(x, y, 1, 1);
    const fg = luminance(x, y);
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  };
  const view = document.getElementById("biliscript-reading-view");
  const rows = [...view.querySelectorAll(".biliscript-reading-item")];
  const [found, bilingual, note, plain] = rows;
  const active = view.querySelector(".biliscript-reading-item.is-active");
  const time = row => row.querySelector(".biliscript-reading-time");
  const text = row => row.querySelector(".biliscript-reading-text");
  const icon = row => time(row).querySelector("svg");
  const hits = [...view.querySelectorAll("mark:not(.search-current)")];
  const current = found.querySelector("mark.search-current");
  const hasBlueTint = row => {
    const box = row.getBoundingClientRect();
    const [r, g, b] = ctx.getImageData(Math.floor(box.left + box.width / 2), Math.floor(box.top + 5), 1, 1).data;
    return b > g && g > r;
  };
  const ratios = {
    current: contrast(current),
    sameRow: contrast(found.querySelector("mark:not(.search-current)")),
    original: contrast(bilingual.querySelector("mark")),
    translation: contrast(bilingual.querySelector(".biliscript-reading-subtext mark")),
    note: contrast(note.querySelector("mark")),
    plain: contrast(plain.querySelector("mark")),
    time: contrast(time(active))
  };
  const colors = {
    current: getComputedStyle(current).backgroundColor,
    time: getComputedStyle(time(active)).color
  };
  const layout = () => rows.map(row => {
    const left = text(row).getBoundingClientRect().left;
    const button = time(row).getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(time(row).firstChild);
    const digits = range.getBoundingClientRect();
    const centered = row === active || Math.abs((digits.left - button.left) - (button.right - digits.right)) < 1;
    return { left, gap: left - button.right, centered, overflow: row.scrollWidth - row.clientWidth };
  });
  const fits = columns => columns.every(({ left, gap, centered, overflow }) =>
    Math.abs(left - columns[0].left) < 1 && gap >= 12 && centered && overflow === 0
  );
  const normal = layout();
  view.style.width = "320px";
  view.style.setProperty("--biliscript-reader-font-scale", "1.6");
  const narrow = layout();
  view.style.width = "100%";
  view.style.removeProperty("--biliscript-reader-font-scale");
  const checks = {
    ...Object.fromEntries(Object.entries(ratios).map(([key, value]) => [key, value >= 4.5])),
    flymeBlue: view.dataset.palette !== "flyme" || [found, note].every(hasBlueTint),
    distinct: hits.every(mark => getComputedStyle(mark).backgroundColor !== colors.current),
    bold: hits.every(mark => Number(getComputedStyle(mark).fontWeight) > Number(getComputedStyle(mark.parentElement).fontWeight)),
    position: rows.every(row => Boolean(icon(row)?.checkVisibility({ visibilityProperty: true, opacityProperty: true })) === (row === active)),
    normal: fits(normal),
    narrow: fits(narrow)
  };
  return { ratios, colors, normal, narrow, failed: Object.keys(checks).filter(key => !checks[key]) };
}

await withBrowser({ loadExtension: false }, async ctx => {
  const viewport = { width: 540, height: 224, deviceScaleFactor: 1, mobile: false };
  const { cdp, target } = await attachPage(ctx.browser, { viewport });
  ctx.cdps = [cdp];
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  const results = [];
  async function sample(palette, theme, active) {
    const name = `${palette}-${theme}-${active}`;
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 0, y: 0 });
    await cdp.send("Page.setDocumentContent", {
      frameId: target.id,
      html: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${css}</style>
        <body data-biliscript-reader-mode="1" style="margin:0"><input hidden value="光线">
        <div id="biliscript-reading-view" class="open" data-theme="${theme}" data-palette="${palette}"
          style="position:static;width:100%;height:auto">
          <div class="biliscript-reading-subtitle" data-hours="${active === 0}"></div>
        </div></body></html>`
    });
    await cdp.evaluate(outputFiles[0].text);
    await cdp.evaluate(`document.querySelector('[data-index="${active}"]').classList.add("is-active");
      document.body.style.webkitTextFillColor = "transparent";
      Promise.all([document.fonts.ready, ...document.getAnimations().map(animation => animation.finished)]).then(() => true)`);
    const point = await cdp.evaluate(`(() => {
      const box = document.querySelector('.is-note-highlighted .biliscript-reading-time').getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    })()`);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await cdp.evaluate(`Promise.allSettled(document.querySelector(".is-note-highlighted .biliscript-reading-time")
      .getAnimations().map(animation => animation.finished)).then(() => true)`);
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
    const result = await cdp.evaluate(`(${measure.toString()})(${JSON.stringify(data)})`);
    results.push({ name, ...result });
    log(`${name} ${JSON.stringify(result.ratios)} 失败项 ${JSON.stringify(result.failed)}`);
    await screenshot(cdp, path.join(output, name + ".png"));
    await cdp.evaluate('document.body.style.filter = "grayscale(1)"');
    await screenshot(cdp, path.join(output, name + "-gray.png"));
  }
  for (const palette of ["flyme", "editorial"]) {
    for (const theme of ["light", "dark"]) {
      await sample(palette, theme, 1);
      await sample(palette, theme, 0);
    }
  }
  const failed = results.filter(row => row.failed.length);
  await writeEvidence(output, { results, failures: failed.length });
  if (failed.length) throw new Error(`字幕状态验收失败 ${failed.length} 组，详见 ${output}`);
});
