

/** Per-session warming strings (Settings choice, session menu, work-status toggle), merged into each locale's main dictionary. */
export const sessionWarmingI18n = {
  en: {
  'settings.ohpichamber.defaults.sessionWarming.aria': 'Prompt cache warming override for the current session',
  'settings.ohpichamber.defaults.sessionWarming.off': 'Off',
  'settings.ohpichamber.defaults.sessionWarming.info': 'Overrides the workspace prompt-cache warming mode for the open session only. Leaving it on the workspace default follows the setting above; choosing a mode here keeps or stops native cache warming for this session even when the workspace default is off.',
  'sessions.sidebar.session.menu.keepWarm': 'Keep warm',
  'sessions.sidebar.session.menu.stopWarm': 'Stop keeping warm',
  'sessions.sidebar.session.menuHint.keepWarm': "Keeps this session's cached context alive after each reply. Each request sends the entire session context to the model and may cost money or count against your subscription quota. Set the duration in Settings.",
  'sessions.sidebar.session.menuHint.stopWarm': 'Turns off prompt-cache warming for this session.',
  'sessions.warming.toggleFailed': "Couldn't change keep warm for this session",
  'settings.ohpichamber.defaults.sessionWarming.label': 'Per-session override',
  'settings.ohpichamber.defaults.sessionWarming.inherit': 'Workspace default ({mode})',
  'settings.ohpichamber.defaults.sessionWarming.idle': 'Keep warm when idle',
  'settings.ohpichamber.defaults.sessionWarming.streaming': 'During replies only',
  'settings.ohpichamber.defaults.sessionWarming.noSession': 'Open a session to set a per-session override.',
  'settings.ohpichamber.defaults.sessionWarming.loading': 'Reading session warming state…',
  'settings.ohpichamber.defaults.sessionWarming.error': 'Could not update session cache warming. Try again.',
  'settings.ohpichamber.defaults.sessionWarming.applied': 'Applied to the active session worker.',
  'settings.ohpichamber.defaults.sessionWarming.failed': 'Saved for this session, but the active worker did not confirm the change.',
  'settings.ohpichamber.defaults.sessionWarming.noActiveWorker': 'Saved for this session; takes effect the next time its worker runs.'
},
  'zh-CN': {
  'settings.ohpichamber.defaults.sessionWarming.aria': '当前会话的提示词缓存预热覆盖设置',
  'settings.ohpichamber.defaults.sessionWarming.off': '关闭',
  'settings.ohpichamber.defaults.sessionWarming.info': '仅对当前打开的会话覆盖工作区的提示词缓存预热模式。保持为工作区默认则会跟随上方设置；在此选择模式后，即使工作区默认处于关闭状态，也会为该会话开启或停止原生缓存预热。',
  'sessions.sidebar.session.menu.keepWarm': '保持预热',
  'sessions.sidebar.session.menu.stopWarm': '停止预热',
  'sessions.sidebar.session.menuHint.keepWarm': "每次回复后保持此会话的缓存上下文。每次请求都会将完整的会话上下文发送给模型，可能产生费用或消耗订阅额度。在设置中选择时长。",
  'sessions.sidebar.session.menuHint.stopWarm': '关闭此会话的提示词缓存预热。',
  'sessions.warming.toggleFailed': '无法更改此会话的预热设置',
  'settings.ohpichamber.defaults.sessionWarming.label': '单会话覆盖',
  'settings.ohpichamber.defaults.sessionWarming.inherit': '工作区默认（{mode}）',
  'settings.ohpichamber.defaults.sessionWarming.idle': '空闲时保持预热',
  'settings.ohpichamber.defaults.sessionWarming.streaming': '仅在回复期间',
  'settings.ohpichamber.defaults.sessionWarming.noSession': '打开一个会话以设置单会话覆盖。',
  'settings.ohpichamber.defaults.sessionWarming.loading': '正在读取会话预热状态…',
  'settings.ohpichamber.defaults.sessionWarming.error': '无法更新会话缓存预热设置，请重试。',
  'settings.ohpichamber.defaults.sessionWarming.applied': '已应用到当前活动的会话工作进程。',
  'settings.ohpichamber.defaults.sessionWarming.failed': '已为该会话保存，但活动工作进程未确认此次更改。',
  'settings.ohpichamber.defaults.sessionWarming.noActiveWorker': '已为该会话保存；将在下次工作进程运行时生效。'
},
} as const;
