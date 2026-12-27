# 浮层与弹窗场景

校验浮层或模态弹窗交互时，须在真实 `body[data-biliscript-reader-mode="1"]` 宿主下使用真实指针点击，并通过 `elementFromPoint` 核验命中目标，禁止仅调用 `.click()`。实现参照 `scenarios/markdown-table-display.mjs`，真机通用纪律见 `docs/rules/verification.md`。
