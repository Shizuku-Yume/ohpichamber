import { z } from 'zod';
import { HOST_TOOLS, ProblemCodeSchema, resolveAgentToolActions, resolveHostToolEnablement } from '@ohpichamber/agent-contract';
import type { HostToolEnablement, HostToolName, ProblemCode } from '@ohpichamber/agent-contract';
import { HostActionRequestSchema } from '@ohpichamber/agent-service/private-protocol';
import type { HostActionRequest, HostActionResult, HostAuthorizationScope } from '@ohpichamber/agent-service/private-protocol';
import { asNonEmptyString, isBoolean, isString } from '../shared/guards.js';
import type { JsonValue } from '../shared/json-values.js';
import { OhPiChamberControlError, asControlError } from './error.js';
import {
  OHPICHAMBER_ALL_ACTIONS,
  OHPICHAMBER_KNOWLEDGE_ACTIONS,
  OHPICHAMBER_PROJECT_ACTIONS_ACTIONS,
  OHPICHAMBER_SECRET_ACTIONS,
} from './actions.js';
import { createProjectKnowledgeActions } from './project-knowledge.js';
import { writeScreenshot } from './screenshots.js';
import { resolveUploadFiles, UploadRefusedError } from '../browser-control/uploads.js';
import type { BrowserControlParameters } from '../browser-control/broker.js';
import { createPageAnswers, createRenderPageAction } from './render-page.js';
import type { PageAnswerInput } from './render-page.js';
import { createSecretRequests } from './secret-request.js';
import { createTerminalReadAction } from './terminal-read.js';
import { createProjectActionsTool } from './project-actions.js';
import { createUsageReadAction } from './usage-read.js';
import { redactGitText } from '../git/redaction.js';
import type { ControlInput, ControlOptions, SessionActionResult, SessionReadAction, SessionReadResults } from './contracts.js';
import { assertSingleScope, createControlScopes } from './control-scopes.js';
import { createModelQueries } from './model-queries.js';
import { buildScheduledTask, patchScheduledTask } from './schedule-input.js';
import type { OhPiChamberControlDependencies } from './service-types.js';
import { createSessionFolderActions } from './session-folders.js';
import { createSessionActions } from './session-actions.js';

export type {
  ControlAgentService,
  ControlDispatchResults,
  ControlHistoryMessage,
  ControlHistoryTurn,
  ControlNotifyResult,
  ControlPrWatch,
  ControlProjectsListing,
  ControlScheduledTaskService,
  ControlScope,
  ControlSessionDispatchPayload,
  ControlSessionLinks,
  ControlSessionService,
  ControlSettings,
  ControlWaits,
  ControlWorkspaceScopesListing,
  OhPiChamberControlDependencies,
  ScheduledTaskExecutionInput,
  ScheduledTaskRecord,
  ScheduledTaskScheduleInput,
} from './service-types.js';

const CONTROL_ACTIONS = new Set(OHPICHAMBER_ALL_ACTIONS);
const TOOL_ACTIONS = new Map<string, Set<string>>(
  HOST_TOOLS.map((tool) => [tool.toolName, new Set(resolveAgentToolActions(tool.toolName))]),
);
const SCHEDULE_TASK_ID_ACTIONS = new Set([
  'schedule.update',
  'schedule.run',
  'schedule.delete',
  'schedule.toggle',
]);

const browserCaptureSchema = z.object({
  base64: z.string().optional(),
  mime: z.string().optional(),
  url: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  viewport: z.string().nullable().optional(),
  width: z.number().nullable().optional(),
  height: z.number().nullable().optional(),
});

const hostScopeSchema = z.object({
  rootSessionId: z.string().min(1),
  projectId: z.string().min(1),
  workspaceId: z.string().min(1),
  cwd: z.string().min(1),
  agentDirectory: z.string().min(1),
  agentDirectoryId: z.string().min(1).optional(),
});

const hostErrorSchema = z.object({
  statusCode: z.number().int().optional(),
  status: z.number().int().optional(),
  code: z.string().optional(),
  message: z.string().optional(),
});

export const createOhPiChamberControlService = (dependencies: OhPiChamberControlDependencies) => {
  const {
    readSettingsFromDiskMigrated,
    readHostToolEnablement,
    service,
    sessionService,
    resolveSessionScope,
    resolveWorkspaceScope,
    listWorkspaceScopes,
    listProjects,
    scheduledTaskService,
    browserControl = null,
    browserUploads = null,
    getTerminalRuntime = null,
    loadQuota = null,
    fileOpen = null,
    notifyUser = null,
    projectContextRuntime = null,
    resolveProjectContextId = null,
    showPlan = null,
    isKnowledgeToolEnabled = async () => true,
    sessionLinks = null,
    isRenderToolEnabled = async () => true,
    isSecretToolEnabled = async () => true,
    hasUnreadChat = async () => false,
    onPageWaitChange = () => { },
    prWatch = null,
    waits = null,
    laterPages = null,
    sharePages = null,
    workflowRuntime = null,
  } = dependencies;

  if (!service?.request) throw new Error('control service requires the Agent service');
  if (!sessionService?.open || !sessionService?.history) {
    throw new Error('control service requires the canonical session service');
  }
  if (!resolveSessionScope || !resolveWorkspaceScope) {
    throw new Error('control service requires Host session and workspace scope resolvers');
  }
  if (!listWorkspaceScopes || !listProjects) {
    throw new Error('control service requires canonical workspace and project listings');
  }
  if (!readSettingsFromDiskMigrated) throw new Error('control service requires settings for feature policy');

  const hostToolEnablement = async (): Promise<HostToolEnablement> => {
    if (readHostToolEnablement) return readHostToolEnablement();
    const settings = await readSettingsFromDiskMigrated().catch(() => null);
    return resolveHostToolEnablement(settings ? { ...settings } : null);
  };
  const isHostToolEnabled = async (toolName: HostToolName): Promise<boolean> =>
    (await hostToolEnablement())[toolName] === true;

  const scopes = createControlScopes({ listProjects, listWorkspaceScopes, resolveWorkspaceScope, resolveSessionScope, sessionService });
  const { projects, resolveProjectDirectory, resolveWorkspaceFor, resolveReadScope, resolveSessionDirectory } = scopes;
  const { models, searchModels } = createModelQueries({ service, readSettingsFromDiskMigrated, resolveWorkspaceFor });
  const folders = createSessionFolderActions(dependencies);
  const { executeSessionAction, moveToWorktree, readSession, setWorkState } = createSessionActions(dependencies, scopes, folders);

  const knowledgeActions = createProjectKnowledgeActions({
    projectContextRuntime,
    resolveProjectContextId,
    isEnabled: isKnowledgeToolEnabled,
    showPlan,
    resolveDirectory: (input: { projectId?: string } = {}) => (input.projectId
      ? resolveProjectDirectory(input.projectId)
      : sessionService.resolveDirectory(input)),
  });

  const pageAnswers = createPageAnswers({ onWaitChange: onPageWaitChange });
  const secretRequests = createSecretRequests({ isEnabled: isSecretToolEnabled, onWaitChange: onPageWaitChange, hasUnreadChat });
  const readTerminal = createTerminalReadAction({
    readSettings: async () => (await readSettingsFromDiskMigrated()) ?? null,
    getTerminalRuntime,
  });
  const projectActionsTool = dependencies.projectActions
    ? createProjectActionsTool({ ...dependencies.projectActions, getTerminalRuntime: getTerminalRuntime ?? (() => null) })
    : null;
  const renderPage = createRenderPageAction({
    isEnabled: isRenderToolEnabled,
    pageAnswers,
    hasUnreadChat,
    readSession: (sessionId) => sessionService.getMetadata(sessionId),
    laterPages,
    sharePages,
  });

  const answerPage = async (input: PageAnswerInput): Promise<{ answered: boolean }> => {
    try {
      return pageAnswers.answer(input);
    } catch (error) {
      const parsedError = hostErrorSchema.safeParse(error);
      if (!laterPages || !parsedError.success || parsedError.data.statusCode !== 404) throw error;
      return laterPages.answer(input);
    }
  };

  const browserAction = async (
    action: string,
    input: ControlInput,
    signal: AbortSignal | undefined,
    contextDirectory: ControlInput['directory'],
    contextSessionId: string | null | undefined,
  ) => {
    if (!browserControl) {
      throw new OhPiChamberControlError('The in-app browser is not available on this server', 503);
    }
    const parameters: BrowserControlParameters = {};
    const tabId = asNonEmptyString(input.tabId);
    if (tabId) {
      if (tabId.length > 128) throw new OhPiChamberControlError('tabId must be an id from browser.snapshot tabs', 400);
      parameters.tabId = tabId;
    }

    const viewportSchema = z.enum(['mobile', 'tablet', 'desktop', 'fill']);
    const readViewport = (required: boolean): void => {
      const viewport = asNonEmptyString(input.viewport);
      if (!viewport) {
        if (required) throw new OhPiChamberControlError('viewport is required for browser.resize', 400);
        return;
      }
      const parsed = viewportSchema.safeParse(viewport);
      if (!parsed.success) {
        throw new OhPiChamberControlError('viewport must be mobile, tablet, desktop, or fill', 400);
      }
      parameters.viewport = parsed.data;
    };

    if (action === 'browser.resize') readViewport(true);

    if (action === 'browser.capture') {
      const label = asNonEmptyString(input.label);
      if (label) parameters.label = label;
    }

    if (action === 'browser.open') {
      readViewport(false);
      const url = asNonEmptyString(input.url);
      if (!url) throw new OhPiChamberControlError('url is required for browser.open', 400);
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new OhPiChamberControlError('url must be an absolute http(s) URL', 400);
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new OhPiChamberControlError('url must use http or https', 400);
      }
      parameters.url = parsed.toString();
    }

    if (action === 'browser.click') {
      const selector = asNonEmptyString(input.selector);
      const text = asNonEmptyString(input.text);
      if (!selector && !text) {
        throw new OhPiChamberControlError('browser.click requires selector or text', 400);
      }
      if (selector) parameters.selector = selector;
      if (text) parameters.text = text;
    }

    if (action === 'browser.snapshot') {
      const selector = asNonEmptyString(input.selector);
      if (selector) parameters.selector = selector;
    }

    if (action === 'browser.inspect') {
      const selector = asNonEmptyString(input.selector);
      if (!selector) throw new OhPiChamberControlError('selector is required for browser.inspect', 400);
      parameters.selector = selector;
    }

    if (action === 'browser.type') {
      const selector = asNonEmptyString(input.selector);
      if (!selector) throw new OhPiChamberControlError('selector is required for browser.type', 400);
      if (!isString(input.value)) {
        throw new OhPiChamberControlError('value is required for browser.type', 400);
      }
      parameters.selector = selector;
      parameters.value = input.value;
      parameters.submit = input.submit === true;
    }

    if (action === 'browser.select') {
      const selector = asNonEmptyString(input.selector);
      if (!selector) throw new OhPiChamberControlError('selector is required for browser.select', 400);
      const hasLabel = isString(input.label);
      const hasValue = isString(input.value);
      if (hasLabel === hasValue) {
        throw new OhPiChamberControlError('browser.select requires exactly one of label or value', 400);
      }
      parameters.selector = selector;
      if (hasLabel && isString(input.label)) parameters.label = input.label;
      else if (isString(input.value)) parameters.value = input.value;
    }

    if (action === 'browser.scroll') {
      const selector = asNonEmptyString(input.selector);
      const direction = asNonEmptyString(input.direction);
      if (!selector && !direction) {
        throw new OhPiChamberControlError('browser.scroll requires direction or selector', 400);
      }
      if (direction) {
        const parsedDirection = z.enum(['up', 'down', 'top', 'bottom']).safeParse(direction);
        if (!parsedDirection.success) {
          throw new OhPiChamberControlError('direction must be up, down, top, or bottom', 400);
        }
        parameters.direction = parsedDirection.data;
      }
      if (selector) parameters.selector = selector;
    }

    if (action === 'browser.upload') {
      const selector = asNonEmptyString(input.selector);
      if (!selector) throw new OhPiChamberControlError('selector is required for browser.upload', 400);
      if (!browserUploads) throw new OhPiChamberControlError('Uploads are not available on this server', 503);
      const directory = asNonEmptyString(contextDirectory);
      let files;
      try {
        const uploadInput: Parameters<typeof resolveUploadFiles>[0] = { paths: input.paths, directory };
        if (directory) uploadInput.tempDirectory = directory;
        files = await resolveUploadFiles(uploadInput);
      } catch (error) {
        if (error instanceof UploadRefusedError) throw new OhPiChamberControlError(error.message, 400);
        throw error;
      }
      parameters.selector = selector;
      parameters.upload = browserUploads.put(files);
    }

    const timeoutMs = action === 'browser.open' || action === 'browser.upload' ? 45_000 : 20_000;
    const context = {
      directory: asNonEmptyString(contextDirectory),
      sessionId: asNonEmptyString(contextSessionId),
    };
    const result = await browserControl.request(action, parameters, { signal, timeoutMs, context });

    if (action === 'browser.capture') {
      const directory = asNonEmptyString(input.directory) || asNonEmptyString(contextDirectory);
      if (!directory) {
        throw new OhPiChamberControlError('directory is required to save a screenshot', 400);
      }
      const parsedCapture = browserCaptureSchema.safeParse(result);
      const capture = parsedCapture.success ? parsedCapture.data : {};
      const saved = await writeScreenshot({
        directory,
        base64: capture.base64 ?? '',
        mime: capture.mime,
        label: isString(input.label) ? input.label : undefined,
      });
      return {
        path: saved.path,
        hint: `Write ![](${saved.path}) in your reply to show this image to the user; it is rendered under your message.`,
        url: capture.url ?? null,
        title: capture.title ?? null,
        viewport: capture.viewport ?? null,
        width: capture.width ?? null,
        height: capture.height ?? null,
      };
    }
    if (result === undefined) return undefined;
    const parsedResult = z.json().safeParse(result);
    return parsedResult.success ? parsedResult.data : z.json().parse(JSON.parse(JSON.stringify(result)));
  };

  function execute(action: 'session.create' | 'session.send', input?: ControlInput, contextDirectory?: ControlInput['directory'], options?: ControlOptions): Promise<SessionActionResult>;
  function execute<Action extends SessionReadAction>(action: Action, input?: ControlInput, contextDirectory?: ControlInput['directory'], options?: ControlOptions): Promise<SessionReadResults[Action]>;
  function execute(action: string, input?: ControlInput, contextDirectory?: ControlInput['directory'], options?: ControlOptions): Promise<JsonValue | object | undefined>;
  async function execute(
    action: string,
    input: ControlInput = {},
    contextDirectory?: ControlInput['directory'],
    options: ControlOptions = {},
  ): Promise<JsonValue | object | undefined> {
    try {
      if (action === 'secret.request') return await secretRequests.request();
      if (OHPICHAMBER_SECRET_ACTIONS.includes(action)) {
        throw new OhPiChamberControlError('Secret execution requires the authenticated ohpichamber_secret worker tool and command approval', 403);
      }
      if (!CONTROL_ACTIONS.has(action)) {
        throw new OhPiChamberControlError(`Unsupported OhPiChamber action: ${action || 'missing'}`, 400);
      }
      if (action === 'folder.list' || action === 'folder.create' || action === 'folder.move') {
        return await folders.execute(action, input, options.contextSessionId, options.contextScope);
      }
      if (input.folder !== undefined && action !== 'session.create' && action !== 'session.moveToWorktree') {
        throw new OhPiChamberControlError('folder applies to session.create, session.moveToWorktree or folder.move', 400);
      }
      if (OHPICHAMBER_KNOWLEDGE_ACTIONS.includes(action)) {
        return await knowledgeActions.execute(action, input, contextDirectory, options.contextSessionId);
      }
      if (OHPICHAMBER_PROJECT_ACTIONS_ACTIONS.includes(action)) {
        if (!projectActionsTool) throw new OhPiChamberControlError('Project actions are not available on this server', 503);
        return await projectActionsTool.execute(action, input, {
          signal: options.signal,
          directory: asNonEmptyString(contextDirectory) ?? null,
          sessionId: asNonEmptyString(options.contextSessionId) ?? null,
        });
      }
      if (action === 'terminal.list' || action === 'terminal.read') {
        const scope = await resolveReadScope(input, contextDirectory, options.contextSessionId, options.contextSessionId ?? undefined);
        const result = await readTerminal(action, { ...input, directory: scope.cwd }, scope.cwd);
        const present = <Terminal extends { cwd?: string; text?: string }>({ cwd: _cwd, ...terminal }: Terminal) => {
          const presented = { ...terminal, directory: scope.displayPath ?? '.' };
          if (isString(terminal.text)) {
            presented.text = redactGitText(terminal.text, {
              secrets: [scope.cwd, scope.agentDirectory],
              maxChars: terminal.text.length,
            });
          }
          return presented;
        };
        return 'terminals' in result ? { terminals: result.terminals.map(present) } : present(result);
      }
      if (action.startsWith('browser.')) {
        return browserAction(action, input, options.signal, contextDirectory, options.contextSessionId);
      }
      if (action === 'notify.send') {
        if (!notifyUser) {
          throw new OhPiChamberControlError('Notifications are not available on this server', 503);
        }
        const result = await notifyUser({
          title: input.title,
          body: input.body,
          showWhenFocused: input.showWhenFocused,
          sessionId: asNonEmptyString(options.contextSessionId) || undefined,
          directory: asNonEmptyString(contextDirectory) || undefined,
        });
        if (result.body === undefined) {
          throw new OhPiChamberControlError(result.problem.detail, result.status);
        }
        return result.body;
      }
      if (action.startsWith('workflow.')) {
        if (!workflowRuntime) throw new OhPiChamberControlError('Workflows are not available on this server', 503);
        return await workflowRuntime.executeAction(action, input, {
          sessionId: asNonEmptyString(options.contextSessionId),
          directory: asNonEmptyString(contextDirectory),
        });
      }
      if (action === 'usage.read') {
        if (!loadQuota) throw new OhPiChamberControlError('Usage is not available on this server', 503);
        const scope = await resolveWorkspaceFor(input, options.contextSessionId ?? '', asNonEmptyString(contextDirectory) ?? '');
        return createUsageReadAction({
          readSettings: async () => (await readSettingsFromDiskMigrated()) ?? null,
          loadQuota: () => loadQuota(scope),
        })(input, { signal: options.signal });
      }
      if (action === 'session.track' || action === 'session.markDone') {
        return setWorkState(input, contextDirectory, options.contextSessionId, action === 'session.track' ? 'open' : 'done');
      }
      if (action === 'render.page') {
        return await renderPage(input, {
          sessionId: asNonEmptyString(options.contextSessionId),
          callId: asNonEmptyString(options.contextCallId),
          directory: asNonEmptyString(contextDirectory),
          signal: options.signal,
        });
      }
      if (action === 'file.open') {
        if (!fileOpen) {
          throw new OhPiChamberControlError('The file viewer is not available on this server', 503);
        }
        return fileOpen.request({
          path: asNonEmptyString(input.path),
          directory: asNonEmptyString(input.directory) || asNonEmptyString(contextDirectory),
          sessionId: asNonEmptyString(options.contextSessionId),
        });
      }
      if (action === 'projects.list') return projects();
      if (action === 'models.list') return models(input, options.contextSessionId, contextDirectory);
      if (action === 'models.search') return searchModels(input, options.contextSessionId, contextDirectory);
      if (action.startsWith('schedule.')) {
        const settings = await readSettingsFromDiskMigrated().catch(() => null);
        if (settings?.agentScheduleToolEnabled === false) {
          throw new OhPiChamberControlError('The scheduled tasks tool is turned off in OhPiChamber settings', 403);
        }
        if (action === 'schedule.status') return scheduledTaskService.status();
        const taskID = asNonEmptyString(input.taskId);
        if (SCHEDULE_TASK_ID_ACTIONS.has(action) && !taskID) {
          throw new OhPiChamberControlError('taskId is required', 400);
        }
        assertSingleScope(input);
        const scope = await resolveWorkspaceFor(input, options.contextSessionId ?? '', asNonEmptyString(contextDirectory) ?? '');
        const hostProjectID = asNonEmptyString(scope.hostProjectId);
        if (!hostProjectID) throw new OhPiChamberControlError('Workspace scope is missing hostProjectId', 500);
        const projectID = await scheduledTaskService.resolveProjectID({ projectId: hostProjectID });
        switch (action) {
          case 'schedule.list':
            return { scheduler: await scheduledTaskService.status(), tasks: await scheduledTaskService.list(projectID) };
          case 'schedule.create': {
            const result = await scheduledTaskService.upsert(projectID, buildScheduledTask(input));
            return { task: result.task, created: result.created };
          }
          case 'schedule.update': {
            if (!taskID) throw new OhPiChamberControlError('taskId is required', 400);
            const existing = (await scheduledTaskService.list(projectID)).find((task) => task.id === taskID);
            if (!existing) throw new OhPiChamberControlError(`Scheduled task not found: ${taskID}`, 404);
            const result = await scheduledTaskService.upsert(projectID, patchScheduledTask(existing, input));
            return { task: result.task, updated: true };
          }
          case 'schedule.run':
            if (!taskID) throw new OhPiChamberControlError('taskId is required', 400);
            return scheduledTaskService.run(projectID, taskID);
          case 'schedule.delete':
            if (!taskID) throw new OhPiChamberControlError('taskId is required', 400);
            return { deleted: true, tasks: await scheduledTaskService.remove(projectID, taskID) };
          case 'schedule.toggle': {
            if (!taskID) throw new OhPiChamberControlError('taskId is required', 400);
            if (!isBoolean(input.disabled)) {
              throw new OhPiChamberControlError('disabled is required for schedule.toggle', 400);
            }
            const task = await scheduledTaskService.setEnabled(projectID, taskID, input.disabled === false);
            return { task, enabled: task?.enabled === true };
          }
        }
      }
      if (action === 'session.create' || action === 'session.send' || action === 'session.fork') {
        return executeSessionAction(action, input, contextDirectory, options.signal, options.contextSessionId, options.contextScope);
      }
      if (action === 'session.moveToWorktree') return moveToWorktree(input, options);
      if (action === 'wait.list' || action === 'wait.start' || action === 'wait.stop') {
        if (!waits) throw new OhPiChamberControlError('Waits are not available on this server', 503);
        const sessionID = options.contextSessionId;
        if (action === 'wait.list') return waits.listWaits(sessionID);
        if (action === 'wait.stop') return waits.stopWaits(sessionID, input.waitId);
        return waits.startWait({ sessionID, directory: asNonEmptyString(contextDirectory), source: input.source, args: input.args });
      }
      if (action === 'pr.watch' || action === 'pr.unwatch') {
        if (!prWatch) throw new OhPiChamberControlError('Pull request watches are not available on this server', 503);
        const explicitSessionID = asNonEmptyString(input.sessionId);
        const sessionID = explicitSessionID || asNonEmptyString(options.contextSessionId);
        if (action === 'pr.unwatch') return prWatch.unwatch(sessionID);
        const directory = asNonEmptyString(input.directory)
          || (explicitSessionID ? await resolveSessionDirectory(explicitSessionID) : null)
          || asNonEmptyString(contextDirectory);
        return prWatch.watch({ sessionID, directory, url: z.json().optional().catch(undefined).parse(input.url) });
      }
      if (action === 'session.link') {
        if (!sessionLinks) throw new OhPiChamberControlError('Linking is not available on this server', 503);
        assertSingleScope(input);
        const explicitSessionID = asNonEmptyString(input.sessionId);
        const sessionID = explicitSessionID || asNonEmptyString(options.contextSessionId);
        const directory = asNonEmptyString(input.directory)
          || (explicitSessionID ? await resolveSessionDirectory(explicitSessionID) : null)
          || asNonEmptyString(contextDirectory);
        const link = input.link ?? { url: input.url, title: input.title, kind: input.kind, identifier: input.identifier };
        return sessionLinks.link({ sessionId: sessionID, directory, link });
      }
      if (action.startsWith('session.')) return await readSession(action, input, contextDirectory, options);
      throw new OhPiChamberControlError(`Unsupported OhPiChamber action: ${action || 'missing'}`, 400);
    } catch (error) {
      throw asControlError(error, `Failed to execute ${action || 'OhPiChamber action'}`);
    }
  }

  const featurePolicy = async (toolName: HostToolName, action: string) => {
    const actions = TOOL_ACTIONS.get(toolName);
    if (!actions || !actions.has(action)) {
      return { code: 'INVALID_REQUEST' as const, status: 400, detail: `Unsupported ${toolName} action: ${action}` };
    }
    if (!await isHostToolEnabled(toolName)) {
      const detail = toolName === 'ohpichamber_actions'
        ? 'The project actions tool is turned off in OhPiChamber settings'
        : `The ${toolName} tool is turned off in OhPiChamber settings`;
      return { code: 'UNAUTHORIZED' as const, status: 403, detail };
    }
    return null;
  };

  const invokeHostAction = async (
    rawScope: HostAuthorizationScope | JsonValue,
    rawRequest: HostActionRequest | JsonValue,
    signal?: AbortSignal,
  ): Promise<HostActionResult> => {
    const fail = (
      code: ProblemCode,
      status: number,
      detail?: string,
    ): HostActionResult => {
      if (detail) return { ok: false, code, status, detail: String(detail) };
      return { ok: false, code, status };
    };
    const parsedScope = hostScopeSchema.safeParse(rawScope);
    if (!parsedScope.success) {
      return fail('INVALID_REQUEST', 400, 'Invalid session scope');
    }
    const scope = parsedScope.data;
    const parsedRequest = HostActionRequestSchema.safeParse(rawRequest);
    if (!parsedRequest.success || parsedRequest.data.sessionId !== scope.rootSessionId) {
      return fail('INVALID_REQUEST', 400, 'Invalid host action request');
    }
    const request = parsedRequest.data;
    const policy = await featurePolicy(request.toolName, request.action);
    if (policy) return fail(policy.code, policy.status, policy.detail);
    if (!resolveSessionScope) return fail('INTERNAL_ERROR', 503, 'Session scope resolver unavailable');
    try {
      const resolved = await resolveSessionScope(request.sessionId);
      if (!resolved || resolved.rootSessionId !== scope.rootSessionId || resolved.projectId !== scope.projectId
        || resolved.workspaceId !== scope.workspaceId || resolved.cwd !== scope.cwd
        || resolved.agentDirectory !== scope.agentDirectory
        || (scope.agentDirectoryId !== undefined && resolved.agentDirectoryId !== scope.agentDirectoryId)) {
        return fail('UNAUTHORIZED', 403, 'Session is outside the authorized scope');
      }
      const input: ControlInput = request.input ?? {};
      let value: JsonValue | object | undefined;
      if (request.toolName === 'ohpichamber_secret') {
        if (request.action === 'secret.run') {
          value = await secretRequests.run(input, {
            sessionId: request.sessionId,
            callId: request.toolCallId ?? null,
            directory: scope.cwd,
            signal,
          });
        } else if (request.action === 'secret.forget') {
          value = secretRequests.forget(request.sessionId);
        } else {
          value = await secretRequests.request();
        }
      } else {
        value = await execute(request.action, input, scope.cwd, {
          signal,
          contextScope: { ...resolved },
          contextSessionId: request.sessionId,
          contextCallId: 'toolCallId' in request ? request.toolCallId : undefined,
        });
      }
      const jsonValue = value === undefined ? null : z.json().parse(JSON.parse(JSON.stringify(value)));
      return { ok: true, value: jsonValue };
    } catch (error) {
      const parsedError = hostErrorSchema.safeParse(error);
      const status = parsedError.success
        ? (parsedError.data.statusCode ?? parsedError.data.status ?? 500)
        : 500;
      const parsedCode = parsedError.success && parsedError.data.code
        ? ProblemCodeSchema.safeParse(parsedError.data.code)
        : null;
      const code = (parsedCode?.success ? parsedCode.data : null)
        ?? (status === 400 || status === 404 ? 'INVALID_REQUEST'
          : status === 403 ? 'UNAUTHORIZED'
            : status === 409 ? 'METADATA_CONFLICT'
              : status === 499 || status === 503 ? 'SERVICE_UNAVAILABLE'
                : 'INTERNAL_ERROR');
      const message = parsedError.success ? parsedError.data.message : undefined;
      return fail(code, status, message);
    }
  };

  return {
    execute,
    invokeHostAction,
    stopProjectActionRuns: (sessionId: string) => projectActionsTool?.stopSessionRuns(sessionId) ?? Promise.resolve(0),
    resolveSessionDirectory,
    answerPage,
    answerSecret: secretRequests.answer,
    secretFields: secretRequests.fields,
  };
};

export type OhPiChamberControlService = ReturnType<typeof createOhPiChamberControlService>;
