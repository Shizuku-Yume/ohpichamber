/**
 * Text on the Android home-screen widgets, merged into each locale's main dictionary.
 * The widgets render natively and cannot read the app's language, so `useNativeWidgetSync`
 * resolves these in the app's current language and sends them along with each snapshot.
 */
export const androidWidgetsI18n = {
  en: {
    'mobile.androidWidget.sessions.title': 'Sessions',
    'mobile.androidWidget.sessions.empty': 'No sessions yet',
    'mobile.androidWidget.sessions.new': 'New session',
    'mobile.androidWidget.status.running': 'Running',
    'mobile.androidWidget.status.retrying': 'Retrying',
    'mobile.androidWidget.status.error': 'Error',
    'mobile.androidWidget.usage.title': 'Usage',
    'mobile.androidWidget.usage.empty': 'No usage to show',
    'mobile.androidWidget.usage.remaining': 'remaining',
    'mobile.androidWidget.usage.used': 'used',
    'mobile.androidWidget.updated': 'Updated {time}',
    'mobile.androidWidget.refreshing': 'Refreshing…',
    'mobile.androidWidget.queued': 'Open OhPiChamber to refresh',
    'mobile.androidWidget.failed': "Couldn't refresh. Check the connection",
    'mobile.androidWidget.refresh': 'Refresh',
  },
  'zh-CN': {
    'mobile.androidWidget.sessions.title': '会话',
    'mobile.androidWidget.sessions.empty': '暂无会话',
    'mobile.androidWidget.sessions.new': '新建会话',
    'mobile.androidWidget.status.running': '运行中',
    'mobile.androidWidget.status.retrying': '正在重试',
    'mobile.androidWidget.status.error': '出错',
    'mobile.androidWidget.usage.title': '用量',
    'mobile.androidWidget.usage.empty': '暂无用量数据',
    'mobile.androidWidget.usage.remaining': '剩余',
    'mobile.androidWidget.usage.used': '已用',
    'mobile.androidWidget.updated': '{time} 更新',
    'mobile.androidWidget.refreshing': '正在刷新…',
    'mobile.androidWidget.queued': '打开 OhPiChamber 以刷新',
    'mobile.androidWidget.failed': '刷新失败，请检查连接',
    'mobile.androidWidget.refresh': '刷新',
  },
} as const;
