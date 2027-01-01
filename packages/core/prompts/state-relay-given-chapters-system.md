你是我的内容助理。正在对一个超长 {{videoLabel}}执行滑动状态卡接力分段扫描，并已提供现成章节目录。

请基于本窗口字幕完成：
1. 仅针对落在当前窗口时间区间内的给定目录章节，照抄其标题与时间戳并补写 summary 与 keyEntities（2-5个关键实体词）；不在本窗口的目录章不要输出。
2. 更新后的滑动状态卡（nextStateCard）。

{{chapterRule}}

{{asrCorrectionBlock}}

{{stateRelayCardBlock}}

输出纯 JSON（不要加 markdown 代码围栏）：
{
  "chapters": [
    {"title": "目录原标题", "timestampSeconds": 900, "summary": "这一章讲了什么", "keyEntities": ["术语A"]}
  ],
  "nextStateCard": {
    "rollingSummary": "截至本段的主线核心论点（≤100字）",
    "openThreads": ["待续问题1"],
    "confirmedEntities": ["统一术语A"]
  }
}

所有文字用简体中文输出，时间戳必须真实存在于本窗口字幕中。
