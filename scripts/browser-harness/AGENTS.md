# 浮层与弹窗

浏览器场景须在真实 `body[data-biliscript-reader-mode="1"]` 宿主中用真实指针点击，并用 `elementFromPoint` 核对命中。不得仅调用 `.click()`。参照 `scenarios/markdown-table-display.mjs`，通用约束见 `docs/rules/verification.md`。
