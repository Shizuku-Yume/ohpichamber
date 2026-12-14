import crypto from 'node:crypto';
import { asNonEmptyString } from '../shared/guards.js';
import { getCheckedOutBranch } from '../git/status.js';
import { isLinkedWorktree } from '../git/worktree-observation.js';
import { OhPiChamberControlError } from './error.js';
import type { TerminalListing, TerminalRead, TerminalRequestFields } from '../terminal/runtime.js';
import type { ActionPlatform, ProjectAction } from '../projects/contracts.js';
import { waitForRun, type ReadinessWait } from './action-readiness.js';
import type { ControlInput } from './contracts.js';

export interface ProjectActionsTerminalRuntime {
  listTerminals: (options?: { directory?: string | undefined }) => TerminalListing[];
  readTerminal: (sessionId: string, options?: { maxBytes?: number }) => TerminalRead | null;
  createSession: (fields: TerminalRequestFields, agentSessionId?: string) => Promise<string>;
  closeTerminal: (sessionId: string | undefined) => Promise<boolean>;
}

interface ProjectActionsSettings {
  agentActionsToolEnabled?: unknown;
  terminalShell?: unknown;
  terminalLoginShells?: unknown;
  projects?: unknown;
}

interface MergedSetup {
  projectActions: (ProjectAction & { source?: 'shared' | 'personal' })[];
  trust: { trusted: boolean };
}

interface OpenUrlCheckout {
  branch: string | null;
  linkedWorktree: boolean;
}

export interface ProjectActionsDependencies {
  readSettings: () => Promise<ProjectActionsSettings | null | undefined>;
  getTerminalRuntime: () => ProjectActionsTerminalRuntime | null | undefined;
  projectPathFor: (directory: string) => Promise<string>;
  readProjectSetup: (projectId: string) => Promise<MergedSetup>;
  readCheckout?: (directory: string) => Promise<OpenUrlCheckout>;
  platform?: NodeJS.Platform;
  readyWait?: ReadinessWait;
}

type StartedBy = 'you' | 'the user' | 'another session';

const OPEN_URL_TEMPLATE = /\{(worktree|branch)\}/g;
const DEFAULT_BRANCHES = new Set(['main', 'master']);
const UNTRUSTED_NOTE = "This shared action comes from the repository's .ohpichamber/project.json, which the user has not trusted on this computer yet."
  + ' The user trusts it once by running one of these actions from the actions menu; until then it cannot run from here.';

const isProjectList = (value: unknown): value is { id?: unknown; path?: unknown }[] => Array.isArray(value);

const readGitCheckout = async (directory: string): Promise<OpenUrlCheckout> => ({
  branch: await getCheckedOutBranch(directory),
  linkedWorktree: await isLinkedWorktree(directory),
});

const actionPlatformOf = (platform: NodeJS.Platform): ActionPlatform | undefined => {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  return platform === 'linux' ? 'linux' : undefined;
};

const isControlCharacter = (character: string) => {
  const code = character.charCodeAt(0);
  return code === 127 || (code < 32 && code !== 9 && code !== 10);
};

const normalizeCommand = (command: string) => [...command.trim().replace(/\r\n|\r/g, '\n')]
  .filter((character) => !isControlCharacter(character))
  .join('');

const hostnameLabel = (name: string) => {
  const label = name.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  if (label.length <= 63) return label;
  const hash = crypto.createHash('sha256').update(label).digest('hex').slice(0, 6);
  return `${label.slice(0, 56).replace(/-+$/, '')}-${hash}`;
};

const tidyHost = (authority: string) => {
  const at = authority.lastIndexOf('@');
  const userInfo = at >= 0 ? authority.slice(0, at + 1) : '';
  const hostPort = authority.slice(at + 1);
  if (hostPort.startsWith('[')) return authority;
  const colon = hostPort.lastIndexOf(':');
  const host = colon >= 0 ? hostPort.slice(0, colon) : hostPort;
  const port = colon >= 0 ? hostPort.slice(colon) : '';
  return `${userInfo}${host.split('.').map((label) => label.replace(/^-+|-+$/g, '')).filter(Boolean).join('.')}${port}`;
};

export const fillOpenUrlTemplate = (template: string, { branch, linkedWorktree }: OpenUrlCheckout) => {
  const values = {
    worktree: linkedWorktree && branch && !DEFAULT_BRANCHES.has(branch) ? hostnameLabel(branch.split('/').pop() ?? '') : '',
    branch: branch ? hostnameLabel(branch) : '',
  };
  const filled = template.replace(OPEN_URL_TEMPLATE, (_match, name: 'worktree' | 'branch') => values[name]);
  const parts = /^([a-z][a-z0-9+.-]*:\/\/)?([^/?#]*)(.*)$/i.exec(filled);
  if (!parts) return filled;
  const [, scheme = '', authority = '', rest = ''] = parts;
  return `${scheme}${tidyHost(authority)}${rest}`;
};

const startedByOf = (purpose: TerminalListing['purpose'], sessionId: string | null): StartedBy => {
  const agentSessionId = purpose.type === 'project-action' ? purpose.agentSessionId : undefined;
  if (!agentSessionId) return 'the user';
  return agentSessionId === sessionId ? 'you' : 'another session';
};

export const createProjectActionsTool = ({
  readSettings,
  getTerminalRuntime,
  projectPathFor,
  readProjectSetup,
  readCheckout = readGitCheckout,
  platform = process.platform,
  readyWait,
}: ProjectActionsDependencies) => {
  const currentPlatform = actionPlatformOf(platform);
  const forThisPlatform = (action: ProjectAction) => !action.platforms?.length
    || (currentPlatform !== undefined && action.platforms.includes(currentPlatform));

  const readActions = async (directory: string, settings: ProjectActionsSettings) => {
    const projectPath = await projectPathFor(directory);
    const project = (isProjectList(settings.projects) ? settings.projects : []).find((entry) => entry.path === projectPath);
    const projectId = asNonEmptyString(project?.id);
    if (!projectId) return null;
    const setup = await readProjectSetup(projectId);
    return setup.projectActions.filter(forThisPlatform).map((action) => ({
      action,
      directory: action.runIn === 'parent' ? projectPath : directory,
      needsTrust: action.source === 'shared' && !setup.trust.trusted,
    }));
  };

  const readEnabledSettings = async () => {
    const settings = await readSettings().catch(() => null);
    return settings?.agentActionsToolEnabled === true ? settings : null;
  };


  const urlOf = async (action: ProjectAction, directory: string): Promise<{ url?: string }> => {
    if (!action.openUrl) return {};
    if (!/\{(worktree|branch)\}/.test(action.openUrl)) return { url: action.openUrl };
    const checkout = await readCheckout(directory).catch(() => null);
    return checkout ? { url: fillOpenUrlTemplate(action.openUrl, checkout) } : {};
  };

  const latestRun = (runtime: ProjectActionsTerminalRuntime, directory: string, actionId: string) => {
    const runs = runtime.listTerminals({ directory })
      .filter((run) => run.purpose.type === 'project-action' && run.purpose.actionId === actionId);
    return runs.find((run) => run.status === 'running')
      ?? runs.sort((left, right) => (right.createdAt ?? 0) - (left.createdAt ?? 0))[0]
      ?? null;
  };

  const describeRun = (run: TerminalListing | null, sessionId: string | null) => (run
    ? { status: run.status, startedBy: startedByOf(run.purpose, sessionId), startedAt: run.createdAt }
    : null);

  const findAction = (actions: NonNullable<Awaited<ReturnType<typeof readActions>>>, requested: string | null) => {
    if (!requested) throw new OhPiChamberControlError('name is required: an action id or name from actions.list', 400);
    const lowered = requested.toLowerCase();
    const found = actions.find((entry) => entry.action.id === requested)
      ?? actions.find((entry) => entry.action.name.toLowerCase() === lowered);
    if (!found) {
      throw new OhPiChamberControlError(`No action ${requested} for this platform. Use one of: ${actions.map((entry) => entry.action.id).join(', ') || 'none'}`, 404);
    }
    return found;
  };

  const alreadyRunning = (run: TerminalListing, sessionId: string | null, url: { url?: string }) => {
    const startedBy = startedByOf(run.purpose, sessionId);
    const note = startedBy === 'you'
      ? 'Your run of this action is already going; it was not started again.'
      : `${startedBy === 'the user' ? 'The user' : 'Another session'} already runs this action, so no second copy started. That run is theirs:`
      + ' use it and read its output with actions.logs, but do not stop or restart it.';
    return { started: false, startedBy, directory: run.cwd, ...url, note };
  };

  const startingBySession = new Map<string, number>();
  const endedWhileStarting = new Set<string>();

  const createRun = async (runtime: ProjectActionsTerminalRuntime, settings: ProjectActionsSettings, action: ProjectAction, directory: string, agentSessionId: string) => {
    const executionId = `agent-${crypto.randomUUID()}`;
    const shell = asNonEmptyString(settings.terminalShell) ?? 'auto';
    const loginShells: unknown[] = Array.isArray(settings.terminalLoginShells) ? settings.terminalLoginShells : [];
    let terminalId: string;
    try {
      terminalId = await runtime.createSession({
        sessionId: executionId, cwd: directory, cols: 120, rows: 32, shell, loginShell: loginShells.includes(shell),
        mode: 'command', command: normalizeCommand(action.command), purpose: { type: 'project-action', actionId: action.id, executionId },
      }, agentSessionId);
    } catch (error) {
      throw new OhPiChamberControlError(`Could not start ${action.name}: ${error instanceof Error ? error.message : String(error)}`, 400);
    }
    return { terminalId, started: terminalId === executionId, run: runtime.listTerminals({ directory }).find((run) => run.sessionId === terminalId) };
  };

  const startRun = async (runtime: ProjectActionsTerminalRuntime, settings: ProjectActionsSettings, action: ProjectAction, directory: string, agentSessionId: string) => {
    startingBySession.set(agentSessionId, (startingBySession.get(agentSessionId) ?? 0) + 1);
    try {
      const result = await createRun(runtime, settings, action, directory, agentSessionId);
      if (result.started && endedWhileStarting.has(agentSessionId)) {
        await runtime.closeTerminal(result.terminalId);
        throw new OhPiChamberControlError(`${action.name} was not started: this session was archived or deleted meanwhile`, 409);
      }
      return result;
    } finally {
      const left = (startingBySession.get(agentSessionId) ?? 1) - 1;
      if (left > 0) startingBySession.set(agentSessionId, left);
      else {
        startingBySession.delete(agentSessionId);
        endedWhileStarting.delete(agentSessionId);
      }
    }
  };

  const execute = async (action: string, input: ControlInput, context: { directory: string | null; sessionId: string | null; signal?: AbortSignal | undefined }) => {
    const settings = await readEnabledSettings();
    if (!settings) throw new OhPiChamberControlError('The project actions tool is turned off in OhPiChamber settings', 403);
    const { directory, sessionId } = context;
    if (!directory) throw new OhPiChamberControlError("This call carries no session folder, so it has no project's actions", 400);
    const runtime = getTerminalRuntime();
    if (!runtime) throw new OhPiChamberControlError('Project actions are not available on this server', 503);
    const actions = await readActions(directory, settings);
    if (!actions) throw new OhPiChamberControlError("This session's folder belongs to no OhPiChamber project, so it has no actions", 404);

    if (action === 'actions.list') {
      return {
        platform: currentPlatform ?? platform,
        actions: await Promise.all(actions.map(async ({ action: entry, directory: runDirectory, needsTrust }) => ({
          id: entry.id,
          name: entry.name,
          command: entry.command,
          directory: runDirectory,
          ...await urlOf(entry, runDirectory),
          needsTrust,
          run: describeRun(latestRun(runtime, runDirectory, entry.id), sessionId),
        }))),
      };
    }

    const { action: chosen, directory: runDirectory, needsTrust } = findAction(actions, asNonEmptyString(input.name));
    const current = latestRun(runtime, runDirectory, chosen.id);

    if (action === 'actions.run') {
      if (needsTrust) throw new OhPiChamberControlError(UNTRUSTED_NOTE, 403);
      if (!sessionId) throw new OhPiChamberControlError('actions.run needs the calling session', 400);
      const url = await urlOf(chosen, runDirectory);
      if (context.signal?.aborted) throw new OhPiChamberControlError('actions.run was cancelled before launch', 499);
      const { started, run, terminalId } = await startRun(runtime, settings, chosen, runDirectory, sessionId);
      if (!run || run.purpose.type !== 'project-action' || run.purpose.actionId !== chosen.id) {
        throw new OhPiChamberControlError('The action terminal is no longer available', 409);
      }
      const purpose = run.purpose;
      const readiness = await waitForRun(() => {
        const currentRun = runtime.readTerminal(terminalId, { maxBytes: 8_192 });
        if (!currentRun || currentRun.cwd !== run.cwd || currentRun.sessionId !== terminalId
          || currentRun.purpose.type !== 'project-action' || currentRun.purpose.actionId !== chosen.id
          || currentRun.purpose.executionId !== purpose.executionId || currentRun.purpose.agentSessionId !== purpose.agentSessionId
          || currentRun.createdAt !== run.createdAt) return null;
        return currentRun;
      }, purpose.agentSessionId === sessionId, context.signal, readyWait);
      if (!started) {
        const previous = alreadyRunning(run, sessionId, url);
        return { ...previous, ...readiness, note: readiness.note + ' ' + previous.note };
      }
      return {
        started: true,
        id: chosen.id,
        directory: runDirectory,
        ...url,
        ...readiness,
        note: readiness.state === 'exited' ? readiness.note : readiness.note + " It runs in the background and shows in the user's actions menu as started by you."
          + ' Read its output with actions.logs, and stop it with actions.stop once it is no longer needed.'
          + ' It also stops when this session is archived or OhPiChamber quits.',
      };
    }

    if (!current) throw new OhPiChamberControlError(`${chosen.name} has not run in ${runDirectory}; actions.run starts it`, 404);

    if (action === 'actions.logs') {
      const read = runtime.readTerminal(current.sessionId, Number.isFinite(input.maxBytes) ? { maxBytes: Number(input.maxBytes) } : {});
      if (!read) throw new OhPiChamberControlError(`${chosen.name} is no longer running and its output is gone`, 404);
      return { id: chosen.id, status: read.status, exitCode: read.exitCode, startedBy: startedByOf(read.purpose, sessionId), text: read.text, truncated: read.truncated };
    }

    if (current.status !== 'running') return { stopped: false, id: chosen.id, note: `${chosen.name} is not running` };
    const startedBy = startedByOf(current.purpose, sessionId);
    if (startedBy !== 'you') {
      throw new OhPiChamberControlError(`${chosen.name} was started by ${startedBy}, so only they stop it. Ask the user if it has to stop`, 403);
    }
    await runtime.closeTerminal(current.sessionId);
    return { stopped: true, id: chosen.id };
  };

  const stopSessionRuns = async (sessionId: string) => {
    if (startingBySession.has(sessionId)) endedWhileStarting.add(sessionId);
    const runtime = getTerminalRuntime();
    if (!runtime) return 0;
    const owned = runtime.listTerminals().filter((run) => run.status === 'running'
      && run.purpose.type === 'project-action' && run.purpose.agentSessionId === sessionId);
    await Promise.allSettled(owned.map((run) => runtime.closeTerminal(run.sessionId)));
    return owned.length;
  };

  return { execute, stopSessionRuns };
};
