/** Generic Host request failure fallback, merged into each locale's main dictionary. */
export const hostRequestErrorI18n = {
  en: {
    'hostRequestError.generic': 'The server could not complete the request. Try again in a moment.',
  },
  'zh-CN': {
    'hostRequestError.generic': '服务器无法完成该请求。请稍后再试。',
  },
} as const;
