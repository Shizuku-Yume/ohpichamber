/**
 * M4 Lane D i18n translations for:
 * - Timeline notices (todo reminder, ttsr, auto-retry, model fallback, model mismatch, cache invalidation)
 * - Rich compaction divider (method badges, token reductions, expand/collapse summary)
 * - Context usage display threshold & speculation markers
 * - Background jobs sheet & widgets (stream inspection, stdin routing, status, terminate)
 */

export const m4LaneDI18n = {
  'zh-CN': {
    "chat.backgroundShells.sheetTitle": "后台任务",
    "chat.backgroundShells.terminalOutput": "终端输出",
    "chat.backgroundShells.pipeStreams": "管道流",
    "chat.backgroundShells.stdinPlaceholder": "向进程发送标准输入 (stdin)…",
    "chat.backgroundShells.send": "发送",
    "chat.backgroundShells.stdinSent": "输入已发送至进程",
    "chat.backgroundShells.stdinFailed": "发送 stdin 失败",
    "chat.backgroundShells.stopped": "任务已停止",
    "chat.backgroundShells.terminate": "终止任务",
    "chat.backgroundShells.close": "关闭",
    "chat.backgroundShells.noOutput": "尚无输出记录",
    "chat.backgroundShells.selectStream": "选择要查看的管道流",
    "chat.backgroundShells.running": "运行中",
    "chat.backgroundShells.ended": "已结束",
    "contextUsage.tooltip.threshold": "压缩阈值：{percent}%",
    "contextUsage.tooltip.speculation": "推测执行阈值：{percent}%",
    "chat.notice.todoReminder": "{count} 项未完成任务 · 提醒 {attempt}/{maxAttempts}",
    "chat.notice.todoReminderSingle": "1 项未完成任务 · 提醒 {attempt}/{maxAttempts}",
    "chat.notice.ttsrTriggered": "注入规则：{name}",
    "chat.notice.ttsrTriggeredMulti": "正在注入 {count} 条规则",
    "chat.notice.autoRetryStart": "自动重试（第 {attempt}/{maxAttempts} 次）",
    "chat.notice.retryFallbackApplied": "模型回退：{from} → {to} ({role})",
    "chat.notice.servedModelMismatch": "模型不匹配：请求 {requested}，实际服务 {served}",
    "chat.notice.cacheInvalidation": "提示词缓存已失效",
    "chat.notice.cacheInvalidationDesc": "因提示词缓存失效重新处理了 {tokens} 个 Token",
    "chat.notice.details": "详情",
    "chat.notice.hide": "收起",
    "chat.compaction.title": "{method} · {before} → {after} Token",
    "chat.compaction.titleNoAfter": "{method} · {before} Token",
    "chat.compaction.reducedTokens": "已从 {before} 压缩至 {after} Token",
    "chat.compaction.tokensCount": "已从 {tokens} Token 压缩",
    "chat.compaction.expandSummary": "展开压缩摘要",
    "chat.compaction.collapseSummary": "折叠压缩摘要",
    "chat.compaction.warning": "警告：{warning}",
    "chat.compaction.method.soft-compacted": "软压缩",
    "chat.compaction.method.remote-compacted": "远程压缩",
    "chat.compaction.method.shaken": "摇动压缩",
    "chat.compaction.method.snap-compacted": "快照压缩",
    "chat.compaction.method.handed-off": "交接完成",
    "chat.compaction.method.compacted": "已压缩",
  },
} as const;
