
const en = {
  readyTitle: '{agent_name} is ready',
  readyMessage: '{model_name} completed the task',
  errorTitle: 'Tool error',
  errorBody: 'An error occurred',
  questionTitle: 'Input needed',
  questionBody: 'Agent is waiting for your response',
  permissionTitle: 'Permission required',
  permissionBody: 'Agent is waiting for your approval',
  planModeTitle: 'Switch to plan mode',
  buildModeTitle: 'Switch to build mode',
  reviewCleanTitle: 'Review finished',
  reviewCleanBody: 'No findings left',
  reviewDisputedTitle: 'Review needs your decision',
  reviewDisputedBody: 'Some findings are still disputed',
  reviewLimitTitle: 'Review stopped after five rounds',
  reviewLimitBody: 'Findings are still open',
  reviewFailedTitle: 'Review failed',
  shareAnswerTitle: '{label} answered “{title}”',
  shareAnswersTitle: '{count} answers to shared pages',
};

const zhCN = {
  readyTitle: '{agent_name} 已完成',
  readyMessage: '{model_name} 已完成任务',
  errorTitle: '工具错误',
  errorBody: '发生错误',
  questionTitle: '需要输入',
  questionBody: '智能体正在等待你的回复',
  permissionTitle: '需要权限',
  permissionBody: '智能体正在等待你的批准',
  planModeTitle: '切换到 Plan 模式',
  buildModeTitle: '切换到 Build 模式',
  reviewCleanTitle: '审查完成',
  reviewCleanBody: '没有剩余问题',
  reviewDisputedTitle: '审查需要你来决定',
  reviewDisputedBody: '部分问题仍有争议',
  reviewLimitTitle: '审查在五轮后停止',
  reviewLimitBody: '仍有未解决的问题',
  reviewFailedTitle: '审查失败',
  shareAnswerTitle: '{label} 回复了“{title}”',
  shareAnswersTitle: '共享页面收到 {count} 条回复',
};

export const NOTIFICATION_TEXT_BY_LOCALE = {
  en,
  'zh-CN': zhCN,
};

const DEFAULT_NOTIFICATION_LOCALE = 'en';

const isNotificationLocale = (value: string): value is keyof typeof NOTIFICATION_TEXT_BY_LOCALE =>
  Object.hasOwn(NOTIFICATION_TEXT_BY_LOCALE, value);

const languageTagLocale = (tag: string) => {
  const normalized = tag.toLowerCase().replace(/_/g, '-');
  if (normalized.startsWith('zh')) return 'zh-CN' as const;
  if (normalized.startsWith('en')) return 'en' as const;
  return undefined;
};

export function detectNotificationSystemLocale(preferredLanguages: readonly string[] = []) {
  for (const language of preferredLanguages) {
    const detected = languageTagLocale(language);
    if (detected) return detected;
  }
  return DEFAULT_NOTIFICATION_LOCALE;
}

const systemLocaleTags = () => {
  const env = typeof process === 'undefined' ? {} : process.env;
  const tagged = [env.LC_ALL, env.LC_MESSAGES, env.LANG].find((value) => typeof value === 'string' && value.trim());
  return tagged ? [tagged] : [];
};

export function normalizeNotificationLocale(value: string | null | undefined, systemLanguages: readonly string[] = systemLocaleTags()) {
  const requested = value?.trim?.();
  if (!requested) return DEFAULT_NOTIFICATION_LOCALE;
  if (isNotificationLocale(requested)) return requested;

  const normalized = requested.toLowerCase().replace(/_/g, '-');
  const tags = Object.keys(NOTIFICATION_TEXT_BY_LOCALE).filter(isNotificationLocale);
  const exact = tags.find((tag) => tag.toLowerCase() === normalized);
  if (exact) return exact;
  const regional = tags.find((tag) => normalized.startsWith(`${tag.toLowerCase()}-`));
  if (regional) return regional;
  const base = normalized.split('-')[0];
  const direct = tags.find((tag) => tag.toLowerCase().split('-')[0] === base);
  if (direct) return direct;
  // A retired stored locale resolves through system-locale detection: any zh*
  // tag maps to Simplified Chinese, everything else falls back to English.
  return detectNotificationSystemLocale(systemLanguages);
}

export function notificationTexts(locale: string | null | undefined, systemLanguages?: readonly string[]) {
  return NOTIFICATION_TEXT_BY_LOCALE[normalizeNotificationLocale(locale, systemLanguages ?? systemLocaleTags())];
}

export function defaultNotificationTemplates(locale: string | null | undefined, systemLanguages?: readonly string[]) {
  const texts = notificationTexts(locale, systemLanguages);
  return {
    completion: { title: texts.readyTitle, message: texts.readyMessage },
    error: { title: texts.errorTitle, message: '{last_message}' },
    question: { title: texts.questionTitle, message: '{last_message}' },
    subtask: { title: texts.readyTitle, message: texts.readyMessage },
  };
}

export function renderNotificationText(template: string, variables: { [key: string]: string | number | null | undefined }) {
  return template.replace(/\{(\w+)\}/g, (_match, key) => {
    const value = variables[key];
    if (value === undefined || value === null) return '';
    return String(value);
  });
}

export interface NotificationTemplate {
  title: string;
  message: string;
}

export function withTemplateDefaults(entry: Partial<NotificationTemplate> | null | undefined, defaults: NotificationTemplate) {
  const pick = (candidate: string | null | undefined, fallback: string) => (candidate?.trim?.() ? candidate : fallback);
  return {
    title: pick(entry?.title, defaults.title),
    message: pick(entry?.message, defaults.message),
  };
}
