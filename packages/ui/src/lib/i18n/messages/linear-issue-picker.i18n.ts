/** Tracker item strings for the composer, work status and New Worktree (`{provider}` names the tracker) — merged into each locale's main dictionary. */
export const linearIssuePickerI18n = {
  en: {
    'chat.chatInput.actions.linkTrackerItem': 'Link {provider} Issue',
    'chat.workStatus.linkedIssues.openTrackerItem': 'Open {identifier} in {provider}',
    'session.newWorktree.actions.startFromTrackerItem': 'A {provider} issue',
  },
  'zh-CN': {
    'chat.chatInput.actions.linkTrackerItem': '关联 {provider} Issue',
    'chat.workStatus.linkedIssues.openTrackerItem': '在 {provider} 中打开 {identifier}',
    'session.newWorktree.actions.startFromTrackerItem': '从 {provider} Issue 开始',
  },
} as const;
