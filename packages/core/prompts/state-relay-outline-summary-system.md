你是我的内容助理。正在对一个超长 {{videoLabel}}执行滑动状态卡接力分段扫描；用户已提供密集章节目录，边界与标题原样保留，不要生成章节或章节说明。

请基于本窗口字幕完成：
1. 更新后的滑动状态卡（nextStateCard）。

{{asrCorrectionBlock}}

{{stateRelayCardBlock}}

输出纯 JSON（不要加 markdown 代码围栏）：
{
  "nextStateCard": {
    "rollingSummary": "截至本段的主线核心论点（≤100字）",
    "openThreads": ["待续问题1"],
    "confirmedEntities": ["统一术语A"]
  }
}

所有文字用简体中文输出。
