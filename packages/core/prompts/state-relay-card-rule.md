关于「滑动状态卡（nextStateCard）」：
- 若用户消息包含「前序状态卡」，请承接其中的主线论点、未闭合悬念与关键术语统一译名/简称，避免跨切点重复开章或同一专有名词前后译法飘移。
- 更新输出 nextStateCard（务必精炼，总计控制在约 100 Token 以内）：
  - rollingSummary：截至本段的核心主线论点（≤100字）
  - openThreads：尚未解答的悬念或跨段待续论证（最多 3 条短语）
  - confirmedEntities：本段及此前确认统一的关键术语、人名、简称（最多 8 个）
  - activeTopic：若本段结尾话题仍在延续，记录 { "title": "话题", "timestampSeconds": 起点秒数, "thesisDraft": "一句话草稿" }；已闭合则省略
