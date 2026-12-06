/**
 * The composer's todo tray: the collapsed row that names the work in progress
 * and its progress, and the labels the expanded checklist uses.
 *
 * The tray opens folded on the active item (or the next pending one) with
 * `closed/total`, and expands to every phase. Status names are read out for
 * each item, so they are translated here rather than left as data attributes.
 */
export const todoTrayI18n = {
  en: {
    'chat.todoTray.expandAria': 'Show all todos',
    'chat.todoTray.collapseAria': 'Collapse todos',
    'chat.todoTray.progressAria': 'Todo progress: {done} of {total}',
    'chat.todoTray.status.pending': 'pending',
    'chat.todoTray.status.inProgress': 'in progress',
    'chat.todoTray.status.completed': 'completed',
    'chat.todoTray.status.abandoned': 'abandoned',
  },
  'zh-CN': {
    'chat.todoTray.expandAria': '显示所有任务',
    'chat.todoTray.collapseAria': '收起任务',
    'chat.todoTray.progressAria': '任务进度：{done}/{total}',
    'chat.todoTray.status.pending': '待处理',
    'chat.todoTray.status.inProgress': '进行中',
    'chat.todoTray.status.completed': '已完成',
    'chat.todoTray.status.abandoned': '已放弃',
  },
} as const;
