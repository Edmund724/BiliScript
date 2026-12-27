# 阅读器弹窗样式

- `#biliscript-reading-view` 内打开的 `<dialog>` 统一由 `reader-gate.css` 的 `body[data-biliscript-reader-mode="1"] #biliscript-reading-view dialog[open]` 恢复 `pointer-events: auto`。禁止在其他样式表（含 `apps/extension/src/entry/styles/`）重复声明 `pointer-events: auto` 或附加 `!important`，以免覆盖退场动画期间的内联样式。
- 表格查看器弹窗居中展示并按内容自适应高度；`.biliscript-md-table-dialog-card` 使用 `max-height: 100%` 封顶，禁止强设 `height: 100%`。
- 修改后运行 `tests/entry/reader-dialog-pointer-events.test.ts` 与 `scripts/browser-harness/scenarios/markdown-table-display.mjs` 验证。
