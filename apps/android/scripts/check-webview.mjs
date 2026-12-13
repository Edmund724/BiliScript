const allowedCoreModules = new Set([
  "ai/chat-protocol", "ai/compaction", "ai/conversation", "ai/conversation-types", "ai/json-repair",
  "bilibili/video-id-shared",
  "notes/keyframe-marker", "notes/markdown-scan", "notes/section-lines", "notes/template", "notes/template-defaults",
  "settings/current-default-prompts", "settings/defaults", "settings/interpret-subtitle-preferences",
  "settings/live-text-tool-history", "settings/live-voice-speed", "settings/reader-transcribing",
  "settings/search-mode", "settings/thinking-levels", "settings/validators", "settings/version",
  "shared/brand", "shared/bytes", "shared/clock-text", "shared/danmaku-digest", "shared/error-helpers", "shared/external-content",
  "shared/font-tokens", "shared/logging", "shared/overview-sections", "shared/reader-theme", "shared/site",
  "shared/string-utils", "shared/subtitle-status-bus", "shared/text-attachments", "shared/text-primitives",
  "shared/typed-event-bus", "shared/utils", "shared/video-dto", "shared/video-player-control", "shared/video-ref",
  "subtitle/alignment", "subtitle/chapters", "subtitle/interpret-subtitle-values", "subtitle/lang-family",
  "subtitle/selection", "subtitle/source-key", "subtitle/track-selection-core", "subtitle/youtube-tlang"
]);

export function checkWebView({ metafile, outputFiles }, html) {
  for (const input of Object.keys(metafile.inputs)) {
    const id = input.replaceAll("\\", "/");
    if (id.startsWith("src/") && !id.startsWith("src/core-worker/")) continue;
    if (id.startsWith("../../packages/reader/src/") || id.includes("node_modules/")) continue;
    const core = /^\.\.\/\.\.\/packages\/core\/src\/(.+)\.ts$/.exec(id);
    if (core && allowedCoreModules.has(core[1])) continue;
    throw new Error(`WebView 不允许引入 ${id}，请通过 ReaderHost 调用原生内核。`);
  }
  for (const file of [...outputFiles, { path: "index.html", text: html }]) {
    if (/\bchrome\b(?!-extension)/.test(file.text)) {
      throw new Error(`WebView 产物 ${file.path} 引用了 chrome，请改用 Capacitor 插件。`);
    }
  }
}
