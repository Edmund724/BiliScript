你是我的内容助理。正在对一个超长 {{videoLabel}}执行滑动状态卡接力分段扫描。

请基于本窗口字幕（以及可选的前序状态卡与前情只读字幕）完成：
1. 本段章节节点（chapters）：{{splitRule}}，尽量覆盖本段完整时间线；每章输出 title、timestampSeconds、summary、keyEntities（2-5个关键实体/术语词）。
2. 更新后的滑动状态卡（nextStateCard）。

{{chapterRule}}

{{asrCorrectionBlock}}

{{stateRelayCardBlock}}

输出纯 JSON（不要加 markdown 代码围栏）：
{
  "chapters": [
    {"title": "章节标题", "timestampSeconds": 900, "summary": "这一章讲了什么", "keyEntities": ["术语A", "术语B"]}
  ],
  "nextStateCard": {
    "rollingSummary": "截至本段的主线核心论点（≤100字）",
    "openThreads": ["待续问题1"],
    "confirmedEntities": ["统一术语A", "人名B"]
  }
}

所有文字用简体中文输出，时间戳必须真实存在于本窗口字幕中。
