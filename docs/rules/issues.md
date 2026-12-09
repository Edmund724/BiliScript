# 议题跟踪与分诊标签

## 议题系统约定

本仓库议题与需求单统一托管在 GitHub Issues，全部操作通过 `gh` 命令行完成（仓库地址由本地 Git 远程配置自动推断）。

- **读取必须带 `--json`**：查看或列出议题与 PR 时必须显式指定 `--json` 字段，禁止无参运行（非交互终端会返回零退出码且无输出）。
- **编号消歧**：GitHub 的 Issue 与 PR 共用编号空间，遇到裸编号 `#<n>` 时先按 PR 查询，查无结果再按 Issue 查询。
- **PR 非分诊入口**：本仓库不将外部 PR 视为需求分诊表面（`PRs as a request surface: no`）。
- **子议题关系**：优先使用 GitHub 原生子议题关联；环境不支持时在子议题正文顶部标注 `Part of #<父编号>`。
- **阻塞依赖**：优先使用 GitHub 原生议题依赖（传阻塞议题的数值数据库 ID，非 `#编号` 或 `node_id`）；不支持时在正文顶部标注 `Blocked by: #<编号>`。全部阻塞项关闭后视为解除阻塞。
- **认领与结单**：开始处理前先将议题指派给自己；结单时先评论最终结论再关闭议题。

## 分诊标签映射

当工程技能提及五类标准分诊角色时，统一映射至以下仓库标签：

| 技能角色 | 仓库标签 | 含义 |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | 待维护者评估分诊 |
| `needs-info` | `needs-info` | 待提交者补充信息 |
| `ready-for-agent` | `ready-for-agent` | 规格明确，可交由自动化代理实现 |
| `ready-for-human` | `ready-for-human` | 需人工实现或裁决 |
| `wontfix` | `wontfix` | 不予处理 |

## 探索地图（Wayfinder）约定

- **地图根议题**：单条贴有 `wayfinder:map` 标签的议题，承载笔记、已定决策与待探索区域。
- **子任务**：作为地图的子议题挂载，按类型贴 `wayfinder:research`、`wayfinder:prototype`、`wayfinder:grilling` 或 `wayfinder:task`。
- **可认领前沿**：列出地图下未关闭、无未结阻塞项且未指派的子议题，按地图顺序优先取首项；关闭后将结论摘要与上下文链接追加至地图的已定决策区。
