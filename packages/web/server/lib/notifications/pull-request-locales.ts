import { normalizeNotificationLocale } from './template-locales.js';

export type PullRequestNotificationEvent = 'merged' | 'closed' | 'removed' | 'checks-failed';

const titles = {
  en: { merged: 'Pull request merged', closed: 'Pull request closed', removed: 'Pull request no longer waiting to merge', 'checks-failed': 'Pull request checks failed' },
  'zh-CN': { merged: '拉取请求已合并', closed: '拉取请求已关闭', removed: '拉取请求不再等待合并', 'checks-failed': '拉取请求检查失败' },
} satisfies Record<string, Record<PullRequestNotificationEvent, string>>;

export const pullRequestNotificationTitle = (locale: string, event: PullRequestNotificationEvent) => titles[normalizeNotificationLocale(locale)][event];
