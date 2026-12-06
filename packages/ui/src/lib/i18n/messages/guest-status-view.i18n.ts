/** Work Status sections an extension's service describes and the app draws: merged into each locale's main dictionary. */
export const guestStatusViewI18n = {
  en: {
    'chat.workStatus.guestView.reading': 'Reading',
    'chat.workStatus.guestView.empty': 'Nothing to show yet',
    'chat.workStatus.guestView.unreachable': "The extension's service didn't answer.",
    'chat.workStatus.guestView.invalid': "The extension's service sent something the app can't show.",
    'chat.workStatus.guestView.actionFailed': "The extension couldn't do that.",
    'chat.workStatus.guestView.pointNow': '{value} · now',
    'chat.workStatus.guestView.pointAgo': '{value} · {seconds} s ago',
  },
  'zh-CN': {
    'chat.workStatus.guestView.reading': '正在读取',
    'chat.workStatus.guestView.empty': '暂无内容',
    'chat.workStatus.guestView.unreachable': '扩展的服务没有响应。',
    'chat.workStatus.guestView.invalid': '扩展的服务返回了应用无法显示的内容。',
    'chat.workStatus.guestView.actionFailed': '扩展无法执行此操作。',
    'chat.workStatus.guestView.pointNow': '{value} · 现在',
    'chat.workStatus.guestView.pointAgo': '{value} · {seconds} 秒前',
  },
} as const;
