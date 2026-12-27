# 阅读器弹窗

- 由 `reader-gate.css` 的 `body[data-biliscript-reader-mode="1"] #biliscript-reading-view dialog[open]` 统一恢复 `pointer-events: auto`。禁止在其他样式重复声明或加 `!important`，避免覆盖退场交互。
- 表格查看器弹窗居中，按内容自适应高度。`.biliscript-md-table-dialog-card` 用 `max-height: 100%` 封顶，禁止 `height: 100%`。
- 验证见 `tests/entry/reader-dialog-pointer-events.test.ts` 与 `scripts/browser-harness/scenarios/markdown-table-display.mjs`。
