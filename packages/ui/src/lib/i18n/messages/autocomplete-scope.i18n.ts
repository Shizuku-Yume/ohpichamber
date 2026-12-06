/** Where an autocomplete item comes from, at the end of its row, and the empty skill list. Merged into each locale's main dictionary. */
export const autocompleteScopeI18n = {
  en: {
    'chat.autocomplete.scope.user': 'user',
    'chat.autocomplete.scope.project': 'project',
    'chat.autocomplete.scope.omp': 'omp',
    'chat.autocomplete.scope.ohpichamber': 'ohpichamber',
    'chat.autocomplete.skillsEmpty': 'No skills found',
  },
  'zh-CN': {
    'chat.autocomplete.scope.user': '用户',
    'chat.autocomplete.scope.project': '项目',
    'chat.autocomplete.scope.omp': 'omp',
    'chat.autocomplete.scope.ohpichamber': 'ohpichamber',
    'chat.autocomplete.skillsEmpty': '未找到技能',
  },
} as const;
