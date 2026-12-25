import { readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_DIST, artifactDir, attachPage, log, screenshot, withBrowser, writeEvidence } from "../harness.mjs";

const output = artifactDir("scenarios/reader-typography");
const styles = ["tokens-primitive", "reader", "reader-gate", "bilingual-subtitles", "github-markdown", "github-markdown-theme", "reader-chat"]
  .map(name => readFileSync(path.join(DEFAULT_DIST, "entry", "styles", name + ".css"), "utf8"))
  .join("\n");
const mixed = "在YouTube上看AI课程时，先用Whisper生成字幕，再把第3章的要点导出为Markdown。";
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${styles}</style></head>
<body data-biliscript-reader-mode="1">
<div id="biliscript-reading-view" class="open" data-biliscript-reader-restore="1" data-biliscript-content-width="fill"
  style="position:static;height:auto;margin:16px;padding:16px;box-sizing:content-box;border:none">
  <div class="biliscript-reading-main">
    <div class="biliscript-reading-item is-active">
      <button class="biliscript-reading-time">12:34:56</button>
      <span class="biliscript-reading-text">点击时间戳，重听第3句。<span class="biliscript-reading-subtext" data-state="ready">Select a timestamp in the transcript to play that part of the video again.<button class="biliscript-speech-btn" aria-label="朗读译文"></button></span></span>
      <span class="biliscript-line-actions"></span>
    </div>
  </div>
  <section class="biliscript-reading-ov-section">
    <div class="biliscript-reading-ov-h">概览<span class="biliscript-reading-ov-meta">原生音画</span></div>
    <p class="biliscript-reading-ov-summary">${mixed}</p>
    <div class="biliscript-reading-ov-chapter-desc"><p>从第3章开始，检查<code>AI模型</code>的输出。</p></div>
  </section>
  <div class="biliscript-reading-chat">
    <div class="chat-messages"><div class="chat-msg chat-msg-assistant"><div class="chat-msg-assistant-body markdown-body">
      <p>回看<button class="chat-timestamp-link">1:23:45</button>处的AI演示。</p>
      <h3>选择字幕格式与导出位置</h3>
      <p>用 <code>Whisper</code> 导出第3章的字幕。InternationalizationAndLocalizationConfiguration</p>
    </div></div></div>
    <div class="chat-note-draft-preview markdown-body"><p>笔记中记录AI模型和第3章的 <code>Whisper</code> 示例。</p></div>
    <textarea class="chat-note-draft-editor" hidden></textarea>
  </div>
</div></body></html>`;

function measure() {
  const view = document.getElementById("biliscript-reading-view");
  const find = selector => view.querySelector(selector);
  const style = selector => getComputedStyle(find(selector));
  const rect = selector => find(selector).getBoundingClientRect();
  const font = selector => parseFloat(style(selector).fontSize);
  const height = selector => parseFloat(style(selector).lineHeight);
  const lines = selector => Math.round(rect(selector).height / height(selector));
  const original = ".biliscript-reading-text";
  const translation = ".biliscript-reading-subtext";
  const time = ".biliscript-reading-time";
  const summary = ".biliscript-reading-ov-summary";
  const chapter = ".biliscript-reading-ov-chapter-desc";
  const note = ".chat-note-draft-preview p";
  const prose = [summary, chapter + " p", ".chat-msg p", note];
  const literal = [
    original, translation, time, chapter + " code", ".chat-msg code", note + " code",
    ".chat-timestamp-link", ".chat-note-draft-editor"
  ];
  const blocks = [original, translation, ...prose, ".chat-msg p:last-child", "h3"];
  const sample = ({ width, scale, palette, theme, expectedSizes }) => {
    view.style.width = width + "px";
    view.style.setProperty("--biliscript-reader-font-scale", scale);
    view.dataset.palette = palette;
    view.dataset.theme = theme;
    const meta = font(".biliscript-reading-ov-meta");
    const secondary = font(translation);
    const body = font(original);
    const timeGap = rect(original).left - rect(time).right;
    const noteCode = font(note + " code");
    const before = rect("h3").top - rect(".chat-msg p").bottom;
    const after = rect(".chat-msg p:last-child").top - rect("h3").bottom;
    const clipped = blocks.filter(selector => {
      const el = find(selector);
      const bounds = el.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(selector === original || selector === translation ? el.firstChild : el);
      return [...range.getClientRects()].some(box => box.left < bounds.left - 1 || box.right > bounds.right + 1 ||
        box.top < bounds.top - 1 || box.bottom > bounds.bottom + 1);
    });
    const speech = rect(".biliscript-speech-btn");
    const checks = {
      sizes: [meta, secondary, body].every((size, index) => Math.abs(size - expectedSizes[index]) < 0.01),
      noteCode: noteCode >= 12,
      roles: font(time) === secondary && font(".chat-msg code") === secondary && font(summary) === body && font(".chat-msg p") === body,
      leading: Math.abs(height(translation) - secondary * 1.5) < 0.01 && Math.abs(height(original) - body * 1.5) < 0.01,
      timeGap: timeGap >= 12,
      speech: Math.abs(speech.top + speech.height / 2 - rect(translation).top - height(translation) / 2) < 1,
      title: before > after && after > 0,
      fit: rect(summary).width === width && clipped.length === 0 && view.scrollWidth <= view.clientWidth + 1,
      wrapping: width > 340 || (lines(".chat-msg p:last-child") > 1 && lines(summary) > 1 && lines(translation) > 1),
      mixed: prose.every(selector => style(selector).textAutospace === "normal"),
      literal: literal.every(selector => style(selector).textAutospace === "no-autospace")
    };
    return {
      width, scale, palette, theme, meta, secondary, body, before, after, clipped, timeGap, noteCode,
      summaryLines: lines(summary), translationLines: lines(translation), leading: height(translation),
      failed: Object.keys(checks).filter(key => !checks[key])
    };
  };
  const scales = [
    { scale: 0.7, expectedSizes: [12, 13.4, 14.8] },
    { scale: 1, expectedSizes: [12, 14, 16] },
    { scale: 1.3, expectedSizes: [15.6, 18.2, 20.8] }
  ];
  return ["flyme", "editorial"].flatMap(palette =>
    ["light", "dark"].flatMap(theme =>
      [320, 340, 540, 656].flatMap(width => scales.map(size => sample({ width, palette, theme, ...size })))
    )
  );
}

await withBrowser({ loadExtension: false }, async ctx => {
  const viewport = { width: 736, height: 1000, deviceScaleFactor: 1, mobile: false };
  const { cdp, target } = await attachPage(ctx.browser, { viewport });
  ctx.cdps = [cdp];
  await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await cdp.send("Page.setDocumentContent", { frameId: target.id, html });
  await cdp.evaluate("document.fonts.ready.then(() => true)");
  const measurements = await cdp.evaluate(`(${measure.toString()})()`);
  const failed = measurements.filter(row => row.failed.length);
  await writeEvidence(output, { measurements, failures: failed.length });
  const height = await cdp.evaluate("Math.ceil(document.getElementById('biliscript-reading-view').getBoundingClientRect().bottom) + 24");
  await cdp.send("Emulation.setDeviceMetricsOverride", { ...viewport, height });
  await screenshot(cdp, path.join(output, "editorial-dark-130.png"));
  log(`排版验证 ${measurements.length} 组，失败 ${failed.length} 组`);
  if (failed.length) throw new Error(JSON.stringify(failed[0]));
});
