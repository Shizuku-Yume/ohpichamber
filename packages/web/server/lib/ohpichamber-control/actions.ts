import { isString } from '../shared/guards.js';
import { HOST_TOOLS, resolveAgentToolActions, resolveAllToolActions } from '@ohpichamber/agent-contract';

interface ControlActionDefinition {
  readonly action: string;
  readonly title: string;
  readonly description: string;
  readonly agentExposed?: false;
}

const OHPICHAMBER_CONTROL_ACTION_DEFINITIONS: readonly ControlActionDefinition[] = Object.freeze([
  { action: 'terminal.list', title: 'List terminal panels', description: 'List terminal panels in the captured workspace; requires the user to enable terminal reading in Settings' },
  { action: 'terminal.read', title: 'Read terminal panel output', description: 'Read output from a terminal sessionId listed in this workspace; optional maxBytes; requires terminal reading enabled in Settings' },
  { action: 'projects.list', title: 'List configured projects', description: 'List configured projects; no parameters' },
  { action: 'models.search', title: 'Search models', description: 'The model catalog, favorites and recent models first; optional query, provider, all, limit, offset' },
  { action: 'models.list', title: 'Show model preferences', description: 'Show default, favorite, and recent model preferences; no parameters' },
  { action: 'folder.list', title: 'List sidebar folders', description: 'List folder ids, parents, counts and current placement in the calling project' },
  { action: 'folder.create', title: 'Create a sidebar folder', description: 'Create name under optional parentId in the calling project; reuses an existing sibling' },
  { action: 'folder.move', title: 'File a session or worktree', description: 'Move sessionId (default: this session) or a worktree directory to folder: id, name (created if missing), or null to unfile' },
  { action: 'session.list', title: 'List sessions', description: 'List sessions; optional projectId or directory, limit (default 10), all, or withStatus' },
  { action: 'session.track', title: 'Track a session', description: 'Put sessionId (default: this session) In work; pinned, archived, child and non-project sessions cannot be tracked' },
  { action: 'session.markDone', title: 'Mark a session done', description: 'Remove sessionId (default: this session) from In work' },
  { action: 'session.create', title: 'Create a session', description: 'Create a session in the current directory by default; prompt is optional. Omit folder to inherit, use a name or id to file it, or null to leave unfiled' },
  { action: 'session.send', title: 'Send a prompt', description: 'Send a new prompt to sessionId; scope with projectId or directory' },
  { action: 'session.fork', title: 'Fork a session', description: 'Fork sessionId; messageId selects the boundary; prompt is optional' },
  { action: 'session.status', title: 'Check session status', description: 'Check sessionId status; directory defaults to the current session' },
  { action: 'session.messages', title: 'Read session messages', description: 'Read text-only messages and current sessionStatus for sessionId; directory and limit 10 are defaults' },
  { action: 'session.link', title: 'Link a change or issue to a session', description: 'Link a change under review (pull or merge request) or an issue, on any service, to a session; requires link, sessionId defaults to the current session. Each link is added beside the others; linking one that is already there updates its title instead of adding it twice. Links are only added; the user removes them' },
  { action: 'pr.watch', title: 'Wait for a pull request', description: 'Watch the pull request at url for a session. A message arrives in this session when a check fails, every check passes, someone comments or reviews, its branch conflicts or falls behind, GitHub removes it from the merge queue, or it is merged or closed. Replaces the watch the session had; sessionId defaults to this session' },
  { action: 'pr.unwatch', title: 'Stop waiting for a pull request', description: 'Stop the pull request watch of sessionId, which defaults to this session; the session is not woken' },
  { action: 'wait.list', title: 'List waits and available sources', description: 'List this session’s timer and script waits, and the sources and arguments it can wait on' },
  { action: 'wait.start', title: 'Start a timer or script wait', description: 'Requires source and args: "timer" with { "minutes": N } (1 to 1440); "script" with { "code": "<JavaScript>", "minutes": N, "hours"?: N }, which runs the script every N minutes without a model for up to hours (24 by default, at most 168) and wakes the session when it returns a non-empty string or { wake }, keeping { state } between runs; or a source and arguments from wait.list. The wait wakes this session when it fires' },
  { action: 'wait.stop', title: 'Stop a timer or script wait', description: 'Stop waitId, or all timer and script waits of this session when waitId is omitted, without waking it' },
  { action: 'schedule.status', title: 'Check scheduler status', description: 'Check scheduler status; no parameters', agentExposed: false },
  { action: 'schedule.list', title: 'List scheduled tasks', description: 'List tasks and scheduler status; scope with projectId or directory' },
  { action: 'schedule.create', title: 'Create a scheduled task', description: 'Create task; requires name, prompt, one schedule selector, and model unless targetSessionId is set. targetSessionId reuses a session; without model it keeps that session selection' },
  { action: 'schedule.update', title: 'Change a scheduled task', description: 'Change taskId in place, keeping its id and run state; pass only what changes: name, prompt, model, variant, agent, targetSessionId (empty clears it), a schedule selector, timezone, disabled' },
  { action: 'schedule.run', title: 'Run a scheduled task', description: 'Run taskId; scope with projectId or directory' },
  { action: 'schedule.delete', title: 'Delete a scheduled task', description: 'Delete taskId; scope with projectId or directory' },
  { action: 'schedule.toggle', title: 'Enable or disable a scheduled task', description: 'Enable or disable taskId; requires the disabled boolean' },
  { action: 'session.moveToWorktree', title: 'Move a session into a new worktree', description: 'Move sessionId (default: this session) into a new worktree of its repository (folder: name, id, null to leave unfiled, omitted to inherit), made the way the New worktree dialog makes one; requires worktree.name. carry names the files whose uncommitted changes move with it. The session moves only after the worktree and the destination workspace exist; a failure removes the worktree and puts the carried changes back, or names the stash that keeps them' },
  { action: 'file.open', title: 'Show a file to the user', description: 'Open path in the user\'s file panel, in front of whatever they had open, so they can look at a result you produced: a screenshot, report, CSV, recording, or generated page. Relative to the session directory. Use it only when seeing the file moves the work forward, not for every file you touch' },
]);

const OHPICHAMBER_WEB_ACTION_DEFINITIONS: readonly ControlActionDefinition[] = Object.freeze([
  { action: 'browser.open', title: 'Open a page in the browser panel', description: 'Open url in the in-app browser panel; use it to look at the running app. Without tabId it opens a new background tab and answers with its tabId: pass that tabId to the following actions to keep working there. With tabId it loads url in that tab. Set viewport to mobile, tablet or desktop to lay the page out at that size. The result says whether this client can drive the page: drivable false means display-only, so later browser actions cannot run there' },
  { action: 'browser.snapshot', title: 'Read the open page', description: 'Read the open page: url, title, visible text, and interactive elements with the selectors the other browser actions accept. Pass selector to read only that part of a long page. Reports any errors the page logged, and lists the open tabs with the ids tabId accepts and who opened each: you, the user, or another session' },
  { action: 'browser.click', title: 'Click on the open page', description: 'Click an element; give selector, or text to match a link or button by its visible label' },
  { action: 'browser.type', title: 'Type into the open page', description: 'Type value into the field matched by selector; set submit to press Enter afterwards' },
  { action: 'browser.select', title: 'Select an option on the open page', description: 'One exact option by label or value in the native select matched by selector' },
  { action: 'browser.upload', title: 'Upload files to the open page', description: 'Attach files from the session folder to the file input matched by selector; paths is a list of file paths' },
  { action: 'browser.scroll', title: 'Scroll the open page', description: 'Scroll the page; direction is up, down, top, or bottom, or pass selector to bring one element into view' },
  { action: 'browser.back', title: 'Go back in the browser panel', description: 'Return to the previous page in this tab; no parameters' },
  { action: 'browser.forward', title: 'Go forward in the browser panel', description: 'Move forward again in this tab; no parameters' },
  { action: 'browser.inspect', title: 'Read how an element renders', description: 'Read the computed styles of the element matched by selector — colours, fonts, spacing, borders — as the page actually renders them' },
  { action: 'browser.capture', title: 'Save a screenshot of the page', description: 'Save what is currently visible in the browser panel as an image file in the project and return its path, so a change can be shown rather than described. Pass label to name it (for example before-fix); the result reports the page, layout and path to reference in your answer' },
  { action: 'browser.resize', title: 'Change the page viewport', description: 'Lay the open page out at a different size; viewport is mobile, tablet, desktop, or fill to use the whole panel' },
  { action: 'browser.close', title: 'Close a browser tab', description: 'Close a tab this session opened; without tabId, its most recent one. Never a tab the user opened' },
]);

export const OHPICHAMBER_WEB_ACTIONS: readonly string[] = Object.freeze(resolveAllToolActions('web'));

const OHPICHAMBER_KNOWLEDGE_ACTION_DEFINITIONS: readonly ControlActionDefinition[] = Object.freeze([
  { action: 'knowledge.list', title: 'List project knowledge', description: 'Notes with text, todos with state and links, plans with their file paths and session. Optional planId and ready filters. List before adding, to avoid duplicates' },
  { action: 'knowledge.save', title: 'Save project knowledge', description: 'Requires kind and body; with id it replaces. A plan body is the whole markdown, and the answer gives its path. A new plan the user asks to save uses this with kind plan, in Plan mode too (the Project knowledge panel does not show session-local local:// plan files). An update may send only the fields it changes: completed, planId or dependsOn; sessionId on a plan, without body' },
  { action: 'knowledge.delete', title: 'Delete project knowledge', description: 'Requires kind and id' },
  { action: 'knowledge.show', title: 'Show a plan to the user', description: 'Open a plan for the user to read, comment on and send to a session; requires kind plan and id' },
]);

export const OHPICHAMBER_KNOWLEDGE_ACTIONS: readonly string[] = Object.freeze(resolveAllToolActions('ohpichamber_knowledge'));

const OHPICHAMBER_NOTIFY_ACTION_DEFINITIONS: readonly ControlActionDefinition[] = Object.freeze([
  { action: 'notify.send', title: 'Notify the user', description: 'Send the user a notification; requires title, body is optional. By default it appears only while the user is away from OhPiChamber; set showWhenFocused only when it cannot wait' },
]);

export const OHPICHAMBER_NOTIFY_ACTIONS: readonly string[] = Object.freeze(resolveAllToolActions('notify'));

const OHPICHAMBER_RENDER_ACTION_DEFINITIONS: readonly ControlActionDefinition[] = Object.freeze([
  { action: 'render.page', title: 'Show a page', description: 'Requires html and title' },
]);

export const OHPICHAMBER_RENDER_ACTIONS: readonly string[] = Object.freeze(resolveAllToolActions('ohpichamber_render'));

export const OHPICHAMBER_SECRET_ACTIONS: readonly string[] = Object.freeze(resolveAllToolActions('ohpichamber_secret'));

export const OHPICHAMBER_USAGE_ACTION_DEFINITIONS: readonly ControlActionDefinition[] = Object.freeze([
  { action: 'usage.read', title: 'Read usage limits', description: 'Usage windows, percentages and resets for configured providers in this workspace; providerId reads one' },
]);

export const OHPICHAMBER_USAGE_ACTIONS: readonly string[] = Object.freeze(resolveAllToolActions('ohpichamber_usage'));

export const OHPICHAMBER_PROJECT_ACTIONS_ACTION_DEFINITIONS: readonly ControlActionDefinition[] = Object.freeze([
  { action: 'actions.list', title: 'List project actions', description: "This project's actions for this computer: id, name, command, the folder it runs in, url when set, and its current or last run with who started it" },
  { action: 'actions.run', title: 'Run a project action', description: 'Start the action name in its folder and wait for terminal readiness, exit or timeout. When the action already runs, nothing starts a second copy and the answer says whose run it is' },
  { action: 'actions.logs', title: 'Read project action output', description: 'The end of the current or last run of the action name as plain text; maxBytes caps it' },
  { action: 'actions.stop', title: 'Stop a project action', description: 'Stop the action name, only a run you started' },
]);

export const OHPICHAMBER_PROJECT_ACTIONS_ACTIONS: readonly string[] = Object.freeze(resolveAllToolActions('ohpichamber_actions'));

const OHPICHAMBER_WORKFLOW_ACTION_DEFINITIONS: readonly ControlActionDefinition[] = Object.freeze([
  { action: 'workflow.check', title: 'Check a workflow', description: 'Compile script, or a saved workflow by name, without running it: its name, description and phases' },
  { action: 'workflow.run', title: 'Propose a workflow run', description: 'script, or name of a saved workflow, with optional args. The user approves the plan in the chat; the report arrives here as a message when the run ends. Returns runId at once' },
  { action: 'workflow.status', title: 'Check a workflow run', description: 'Phases, agents with their state, key and session id, recent log lines and a result preview of runId' },
  { action: 'workflow.result', title: 'Read a workflow result', description: "The whole result of runId; with agent (its key or session id) that agent's prompt and full answer" },
  { action: 'workflow.stop', title: 'Stop a workflow run', description: 'Stop runId; its running agents are interrupted' },
  { action: 'workflow.resume', title: 'Resume a workflow run', description: 'Run a stopped or failed runId again: agents asked the same as before return their saved answer, the rest run' },
  { action: 'workflow.save', title: 'Save a workflow', description: 'Save script as .ohpichamber/workflows/<meta.name>.js in this project, to run later by name; overwrite replaces one' },
  { action: 'workflow.list', title: 'List workflows', description: "This project's saved workflows and this session's runs" },
]);

export const WORKFLOW_ANSWER_TOOL = 'ohpichamber_workflow_answer';

const OHPICHAMBER_WORKFLOW_ANSWER_ACTION_DEFINITIONS: readonly ControlActionDefinition[] = Object.freeze([
  { action: 'workflow.answer', title: 'Submit a workflow answer', description: 'Only for a workflow agent whose prompt asks for it: answer, a JSON value matching the schema in that prompt. Checked on the spot; a mismatch says what to fix' },
]);

const OHPICHAMBER_WORKFLOW_ANSWER_ACTIONS: readonly string[] = Object.freeze(['workflow.answer']);

export const OHPICHAMBER_WORKFLOW_ACTIONS: readonly string[] = Object.freeze(resolveAllToolActions('ohpichamber_workflow'));

export const OHPICHAMBER_AGENT_TOOL_ACTIONS: readonly string[] = Object.freeze(resolveAgentToolActions('ohpichamber'));

export const OHPICHAMBER_ALL_ACTIONS: readonly string[] = Object.freeze(
  HOST_TOOLS.flatMap((tool) => tool.actions.map(({ action }) => action)),
);

const ACTIONS_BY_TOOL = new Map<string, readonly string[]>([
  ...HOST_TOOLS.map((tool) => [tool.toolName, resolveAllToolActions(tool.toolName)] as const),
  [WORKFLOW_ANSWER_TOOL, OHPICHAMBER_WORKFLOW_ANSWER_ACTIONS],
]);

{
  const tableActions: ReadonlySet<string> = new Set(HOST_TOOLS.flatMap((tool) => tool.actions.map(({ action }) => action)));
  const cataloged = [
    ...OHPICHAMBER_CONTROL_ACTION_DEFINITIONS,
    ...OHPICHAMBER_WEB_ACTION_DEFINITIONS,
    ...OHPICHAMBER_KNOWLEDGE_ACTION_DEFINITIONS,
    ...OHPICHAMBER_NOTIFY_ACTION_DEFINITIONS,
    ...OHPICHAMBER_RENDER_ACTION_DEFINITIONS,
    ...OHPICHAMBER_USAGE_ACTION_DEFINITIONS,
    ...OHPICHAMBER_PROJECT_ACTIONS_ACTION_DEFINITIONS,
    ...OHPICHAMBER_WORKFLOW_ACTION_DEFINITIONS,
    ...OHPICHAMBER_WORKFLOW_ANSWER_ACTION_DEFINITIONS,
  ];
  const deadDefinitions = cataloged.map(({ action }) => action).filter((action) => !tableActions.has(action));
  if (deadDefinitions.length > 0) {
    throw new Error(`ohpichamber-control action catalog drifted from the Host tool table: dead definitions [${deadDefinitions.join(', ')}]`);
  }
}

const bareName = (action: string): string => {
  const separator = action.indexOf('.');
  return separator === -1 ? action : action.slice(separator + 1);
};

const uniqueMatch = (candidates: readonly string[], requested: string): string | null => {
  const matches = candidates.filter((candidate) => bareName(candidate) === requested);
  return matches.length === 1 ? (matches[0] ?? null) : null;
};

export type ResolvedAgentToolAction = { action: string; error?: never } | { error: string; action?: never };

export const resolveAgentToolAction = (
  requested: string | null | undefined,
  toolName?: string | null | undefined,
): ResolvedAgentToolAction => {
  const value = isString(requested) ? requested.trim() : '';
  const scoped = toolName ? (ACTIONS_BY_TOOL.get(toolName) ?? null) : null;
  const known = scoped ?? OHPICHAMBER_ALL_ACTIONS;

  if (value && known.includes(value)) {
    return { action: value };
  }
  if (value) {
    const resolved = uniqueMatch(known, value)
      ?? (scoped ? null : uniqueMatch(OHPICHAMBER_ALL_ACTIONS, value));
    if (resolved) {
      return { action: resolved };
    }
  }

  return {
    error: `Unsupported OhPiChamber action: ${value || 'missing'}. Use one of: ${known.join(', ')}`,
  };
};
