/** Failed update checks, merged into each locale's main dictionary. */
export const updateCheckErrorsI18n = {
  en: {
    'updateDialog.error.checkServerError': "GitHub didn't send the update files (HTTP {status}). The problem is on GitHub's side; check again in a few minutes.",
    'updateDialog.error.checkOffline': "Couldn't reach GitHub to check for updates. Check your internet connection and try again.",
    'updateDialog.error.checkFailed': "Couldn't check for updates: {detail}",
  },
  'zh-CN': {
    'updateDialog.error.checkServerError': 'GitHub 未返回更新文件 (HTTP {status})。这是 GitHub 端的问题，请过几分钟再检查。',
    'updateDialog.error.checkOffline': '无法连接 GitHub 检查更新。请检查网络连接后重试。',
    'updateDialog.error.checkFailed': '无法检查更新：{detail}',
  },
} as const;
