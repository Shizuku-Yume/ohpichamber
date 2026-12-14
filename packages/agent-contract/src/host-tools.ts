import { z } from 'zod';

export interface HostToolActionDefinition {
  readonly action: string;
  readonly agentExposed: boolean;
}

export interface HostToolDefinition {
  readonly toolName: string;
  readonly settingsKey: string;
  readonly defaultEnabled: boolean;
  readonly actions: readonly HostToolActionDefinition[];
  readonly description: string;
}

const OHPICHAMBER_WAIT_DESCRIPTION_WITHOUT_SCRIPT = 'wait.list lists this session’s timer waits and available sources. wait.start takes source and args from wait.list (e.g. "timer" and {"minutes":5}) and wakes this session when the wait fires. wait.stop takes optional waitId and stops that wait or all timer waits without waking the session.';
export const OHPICHAMBER_WAIT_DESCRIPTION_WITH_SCRIPT = 'wait.list lists this session’s timer and script waits and available sources. wait.start takes source and args from wait.list (e.g. "timer" and {"minutes":5}, or "script" and {"code":"return \\"deployed\\"","minutes":5}) and wakes this session when the wait fires. wait.stop takes optional waitId and stops that wait or all timer and script waits without waking the session.';

export const OHPICHAMBER_TOOL_DESCRIPTION = 'Invoke retained OhPiChamber project/model, session, pull request watch, schedule or file.open actions in the captured workspace. '
  + 'Pass action parameters inside input, for example {"action":"pr.watch","input":{"url":"https://github.com/owner/repo/pull/123"}} or {"action":"session.list","input":{}}. '
  + 'pr.watch watches a GitHub pull request at url for check status, reviews/comments, conflicts, or merge, waking the session with a message on change; requires url, optional sessionId (defaults to calling session) and directory. '
  + 'pr.unwatch stops watching a pull request for optional sessionId (defaults to calling session) without waking it. '
  + 'folder.list shows sidebar folders in the calling project. folder.create takes name and optional parentId. folder.move files a root session (sessionId, default this one) or worktree (directory) using folder: id, name (created if missing), or null to unfile. session.create and session.moveToWorktree accept folder too; omit to inherit in the same project, null to leave unfiled. '
  + 'session.track puts a root project session In work; session.markDone removes it. Both accept sessionId, defaulting to this session. Pinned sessions and worktrees cannot be tracked. '
  + OHPICHAMBER_WAIT_DESCRIPTION_WITHOUT_SCRIPT;

export const ohpichamberToolDescription = ({ scriptWaits }: { scriptWaits: boolean }): string =>
  scriptWaits
    ? OHPICHAMBER_TOOL_DESCRIPTION.replace(OHPICHAMBER_WAIT_DESCRIPTION_WITHOUT_SCRIPT, OHPICHAMBER_WAIT_DESCRIPTION_WITH_SCRIPT)
    : OHPICHAMBER_TOOL_DESCRIPTION;

const expose = <A extends string>(action: A) => ({ action, agentExposed: true as const });
const cliOnly = <A extends string>(action: A) => ({ action, agentExposed: false as const });

export const HOST_TOOLS = Object.freeze([
  {
    toolName: 'ohpichamber',
    settingsKey: 'agentControlToolEnabled',
    defaultEnabled: true,
    actions: Object.freeze([
      expose('terminal.list'),
      expose('terminal.read'),
      expose('projects.list'),
      expose('models.search'),
      expose('models.list'),
      expose('folder.list'),
      expose('folder.create'),
      expose('folder.move'),
      expose('session.list'),
      expose('session.track'),
      expose('session.markDone'),
      expose('session.create'),
      expose('session.send'),
      expose('session.fork'),
      expose('session.status'),
      expose('session.messages'),
      expose('session.link'),
      expose('session.moveToWorktree'),
      expose('pr.watch'),
      expose('pr.unwatch'),
      expose('wait.list'),
      expose('wait.start'),
      expose('wait.stop'),
      cliOnly('schedule.status'),
      expose('schedule.list'),
      expose('schedule.create'),
      expose('schedule.update'),
      expose('schedule.run'),
      expose('schedule.delete'),
      expose('schedule.toggle'),
      expose('file.open'),
    ]),
    description: OHPICHAMBER_TOOL_DESCRIPTION,
  },
  {
    toolName: 'web',
    settingsKey: 'agentWebToolEnabled',
    defaultEnabled: true,
    actions: Object.freeze([
      expose('browser.open'),
      expose('browser.snapshot'),
      expose('browser.click'),
      expose('browser.type'),
      expose('browser.select'),
      expose('browser.upload'),
      expose('browser.scroll'),
      expose('browser.back'),
      expose('browser.forward'),
      expose('browser.inspect'),
      expose('browser.capture'),
      expose('browser.resize'),
      expose('browser.close'),
    ]),
    description: 'Invoke retained browser navigation, snapshot, interaction, inspection, capture and resize actions. Browser credentials remain with the Host.',
  },
  {
    toolName: 'ohpichamber_knowledge',
    settingsKey: 'agentKnowledgeToolEnabled',
    defaultEnabled: true,
    actions: Object.freeze([
      expose('knowledge.list'),
      expose('knowledge.save'),
      expose('knowledge.delete'),
      expose('knowledge.show'),
    ]),
    description: "The project's Notes, Todos and Plans, shown in OhPiChamber's Project knowledge panel and shared by its sessions. One action per call. "
      + 'knowledge.list returns everything unless planId or ready narrows it; read it before answering a question the project notes may hold. '
      + 'knowledge.save requires kind and body; with id it replaces, and an update may send only completed, planId or dependsOn. '
      + "Notes are short facts the user wants at hand; your own learnings go to memory. Todos are the user's backlog: add one when asked or when you stop with work left, never for the steps of your current task. "
      + 'Plans are markdown files: list gives their paths, and read or edit one with your file tools; save creates or replaces one whole. '
      + 'A new plan the user asks to save goes through knowledge.save with kind plan, in Plan mode too: the Project knowledge panel does not show session-local local:// plan files. Write a plan in local:// only for Plan mode proposals or when the user asks for a file. '
      + 'knowledge.show opens a plan for the user. knowledge.delete requires kind and id.',
  },
  {
    toolName: 'notify',
    settingsKey: 'agentNotifyToolEnabled',
    defaultEnabled: false,
    actions: Object.freeze([expose('notify.send')]),
    description: 'Invoke notify.send for an authorized OhPiChamber notification.',
  },
  {
    toolName: 'ohpichamber_usage',
    settingsKey: 'agentUsageToolEnabled',
    defaultEnabled: false,
    actions: Object.freeze([expose('usage.read')]),
    description: 'Invoke usage.read to read provider usage limits in this workspace. Optional providerId selects one provider; otherwise returns every configured provider. Account details and credentials are never returned.',
  },
  {
    toolName: 'ohpichamber_actions',
    settingsKey: 'agentActionsToolEnabled',
    defaultEnabled: false,
    actions: Object.freeze([
      expose('actions.list'),
      expose('actions.run'),
      expose('actions.logs'),
      expose('actions.stop'),
    ]),
    description: "Project actions: the commands the user saved to run this project, such as its dev server, the same ones the actions menu runs. "
      + "actions.list shows the ones for this computer, then actions.run starts one in the folder it belongs to (this session's folder, or the project root for some). When the project has an action for what you need running, use actions.run for it instead of starting it yourself in a shell: the user sees your run in the actions menu and does not start a second copy. "
      + "actions.run waits up to 105 seconds for the running app to announce readiness in its own terminal, exit or time out. Check ready and state; no HTTP request is sent. "
      + "A run is a background terminal the user sees in the actions menu, marked as started by you; read what it printed with actions.logs and stop it with actions.stop once it is no longer needed. "
      + "When the action already runs, run starts no second copy and tells you whose run it is: a run the user or another session started is theirs, so use it and read its output, but never stop or restart it.",
  },
  {
    toolName: 'ohpichamber_render',
    settingsKey: 'agentRenderToolEnabled',
    defaultEnabled: true,
    actions: Object.freeze([expose('render.page')]),
    description: 'Show a page in the chat: one complete HTML document or one openui-lang program, with a title, in the same call. '
      + 'With awaitAnswer the page waits for the user\'s answer and returns their summary and data; without it the page is only shown. '
      + 'With answerLater, for a decision the rest of the task does not wait on, the call returns at once and the page stays open, across restarts, until the user answers or declines; the answer arrives later as a message in this session. '
      + 'With share ({"recipients":["Name"]}) the page is for people outside this chat: the user sends each link and PIN from the card, you never see them, and each answer arrives later as a message; it goes with neither awaitAnswer nor answerLater. '
      + 'The chat draws the page inline, so do not restate what it already says.',
  },
  {
    toolName: 'ohpichamber_secret',
    settingsKey: 'agentSecretToolEnabled',
    defaultEnabled: true,
    actions: Object.freeze([
      expose('secret.run'),
      expose('secret.forget'),
      expose('secret.request'),
    ]),
    description: 'Run one approved command with secrets supplied privately by the user. secret.run requires program, args (optional), reason, and inputs: [{env,label,placeholder?}]. Values enter only the child environment, never tool arguments; stdout and stderr are redacted. Remembered values last ten minutes in memory; secret.forget clears this session. secret.request file mode is disabled because secrets must not be saved to disk.',
  },
  {
    toolName: 'ohpichamber_workflow',
    settingsKey: 'agentWorkflowToolEnabled',
    defaultEnabled: true,
    actions: Object.freeze([
      expose('workflow.check'),
      expose('workflow.run'),
      expose('workflow.status'),
      expose('workflow.result'),
      expose('workflow.stop'),
      expose('workflow.resume'),
      expose('workflow.save'),
      expose('workflow.list'),
      expose('workflow.answer'),
    ]),
    description: 'Propose, check, run, inspect, stop or resume multi-agent workflows in the project. Actions: workflow.run, workflow.check, workflow.status, workflow.result, workflow.stop, workflow.resume, workflow.save, workflow.list.',
  },
] as const satisfies readonly HostToolDefinition[]);

export type HostToolName = (typeof HOST_TOOLS)[number]['toolName'];

export type HostToolDefinitionFor<N extends HostToolName> = Extract<(typeof HOST_TOOLS)[number], { toolName: N }>;

export type HostToolAgentActions<N extends HostToolName> =
  Extract<HostToolDefinitionFor<N>['actions'][number], { agentExposed: true }>['action'];

export type HostToolActions<N extends HostToolName> = HostToolDefinitionFor<N>['actions'][number]['action'];
export const HOST_TOOL_NAMES: readonly HostToolName[] = Object.freeze(HOST_TOOLS.map((tool) => tool.toolName));

const hostToolByName = new Map<string, (typeof HOST_TOOLS)[number]>(HOST_TOOLS.map((tool) => [tool.toolName, tool]));

export const hostToolDefinition = (toolName: string): (typeof HOST_TOOLS)[number] | undefined => hostToolByName.get(toolName);

export const resolveAgentToolActions = (toolName: string): readonly string[] => {
  const tool = hostToolByName.get(toolName);
  if (!tool) return [];
  return tool.actions.filter(({ agentExposed }) => agentExposed).map(({ action }) => action);
};

export const resolveAllToolActions = (toolName: string): readonly string[] => {
  const tool = hostToolByName.get(toolName);
  if (!tool) return [];
  return tool.actions.map(({ action }) => action);
};

export interface HostToolEnablement {
  readonly ohpichamber: boolean;
  readonly web: boolean;
  readonly ohpichamber_knowledge: boolean;
  readonly notify: boolean;
  readonly ohpichamber_usage: boolean;
  readonly ohpichamber_actions: boolean;
  readonly ohpichamber_render: boolean;
  readonly ohpichamber_secret: boolean;
  readonly ohpichamber_workflow: boolean;
}

const SettingsLikeSchema = z.looseObject({}).nullish();
type SettingsLike = z.infer<typeof SettingsLikeSchema>;

export const resolveHostToolEnablement = (
  settings: SettingsLike,
  { workflowAvailable = true }: { workflowAvailable?: boolean } = {},
): HostToolEnablement => {
  const container = SettingsLikeSchema.safeParse(settings);
  const record = container.success ? container.data : null;
  const resolved: { -readonly [K in keyof HostToolEnablement]?: boolean } = {};
  for (const tool of HOST_TOOLS) {
    const raw = record?.[tool.settingsKey];
    const parsed = z.boolean().safeParse(raw);
    resolved[tool.toolName] = parsed.success ? parsed.data : tool.defaultEnabled;
  }
  if (!workflowAvailable) resolved.ohpichamber_workflow = false;
  // SAFETY: the loop above assigns every HOST_TOOLS row exactly once and HostToolName is derived from those rows, so every key is present.
  return resolved as HostToolEnablement;
};
