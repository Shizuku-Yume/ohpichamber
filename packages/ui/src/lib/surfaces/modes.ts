export const BUILT_IN_CONTEXT_PANEL_MODES = [
  'diff',
  'walkthrough',
  'file',
  'context',
  'chat',
  'browser',
  'git',
  'pr',
  'notes',
  'terminal',
  'workflows',
  'subagents',
  'pages',
] as const;

export type ContextPanelMode = (typeof BUILT_IN_CONTEXT_PANEL_MODES)[number];

const BUILT_IN_MODE_SET = new Set<string>(BUILT_IN_CONTEXT_PANEL_MODES);

export const isContextPanelMode = (mode: string): mode is ContextPanelMode => {
  return BUILT_IN_MODE_SET.has(mode);
};
