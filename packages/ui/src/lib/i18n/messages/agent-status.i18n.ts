

/**
 * What the agent is doing, shown in the status row above the composer and in
 * the scroll-to-bottom pill, merged into each locale's main dictionary.
 *
 * Each phrase is a predicate: `chat.statusRow.modelStatus` puts it after the
 * model's name ("Opus is running a command"), and without a model it stands
 * alone with its first letter capitalised ("Running a command"), so it has to
 * read well both ways. Counted phrases use ICU plural syntax,
 * `{count, plural, one {# file} other {# files}}`, with the categories the
 * locale needs (`Intl.PluralRules`); `#` becomes the number. They are shown
 * only for two or more parallel calls.
 *
 * A new status is one key here in every locale plus its mapping in
 * `hooks/useAssistantStatus.ts`; `agent-status.i18n.test.ts` checks the rest.
 */
export const agentStatusI18n = {
  en: {
  'chat.agentStatus.working': 'working',
  'chat.agentStatus.thinking': 'thinking',
  'chat.agentStatus.waitingPermission': 'waiting for permission',
  'chat.agentStatus.usingTool': 'using {name}',
  'chat.agentStatus.sessions.unlink': 'removing a link from the work',
  'chat.agentStatus.retry': 'Retrying',
  'chat.agentStatus.retry.in': 'Retrying in {time}',
  'chat.agentStatus.retry.attempt': 'Retrying · attempt {attempt} of {max}',
  'chat.agentStatus.retry.inAttempt': 'Retrying in {time} · attempt {attempt} of {max}',
  'chat.agentStatus.compacting': 'compacting the conversation',
  'chat.agentStatus.actions': 'checking project actions',
  'chat.agentStatus.actions.run': 'running a project action',
  'chat.agentStatus.actions.stop': 'stopping a project action'
},
  'zh-CN': {
  'chat.agentStatus.working': '正在工作',
  'chat.agentStatus.thinking': '正在思考',
  'chat.agentStatus.waitingPermission': '正在等待授权',
  'chat.agentStatus.usingTool': '正在使用{name}',
  'chat.agentStatus.sessions.unlink': '正在从工作中移除链接',
  'chat.agentStatus.retry': '正在重试',
  'chat.agentStatus.retry.in': '将在{time}后重试',
  'chat.agentStatus.retry.attempt': '正在重试 · 第 {attempt}/{max} 次尝试',
  'chat.agentStatus.retry.inAttempt': '将在{time}后重试 · 第 {attempt}/{max} 次尝试',
  'chat.agentStatus.compacting': '正在压缩对话',
  'chat.agentStatus.actions': '正在查看项目操作',
  'chat.agentStatus.actions.run': '正在运行项目操作',
  'chat.agentStatus.actions.stop': '正在停止项目操作'
},
} as const;
