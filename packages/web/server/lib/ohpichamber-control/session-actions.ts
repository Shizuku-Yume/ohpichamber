import path from 'node:path';
import { thinkingLevelToReasoningEffort, type CapturedSendOptions, type PromptRequest } from '@ohpichamber/agent-contract';
import { z } from 'zod';
import type { SessionMetadata } from '../ohpichamber-sessions/session-metadata-store.js';
import { readWorkSettings } from '../session-work/settings.js';
import { isPinnedMetadata, userStatePatch } from '../session-work/state.js';
import { asNonEmptyString, isBoolean, isRecord, isString } from '../shared/guards.js';
import type { JsonValue } from '../shared/json-values.js';
import type { ControlInput, ControlOptions, TextMessage } from './contracts.js';
import { assertSingleScope, type createControlScopes } from './control-scopes.js';
import { OhPiChamberControlError } from './error.js';
import { parseGoalTokenBudget, parseModel } from './execution-input.js';
import type {
  ControlDispatchResults,
  ControlSessionDispatchPayload,
  ControlSessionService,
  OhPiChamberControlDependencies,
} from './service-types.js';
import type { createSessionFolderActions } from './session-folders.js';
import { asPublicStatus, createSessionHistory } from './session-history.js';
import { createSessionWait, normalizeWaitTimeoutMs } from './session-wait.js';

const RESULT_PENDING_NOTE = 'The session runs in the background. Its final answer will be delivered to you automatically as a message when it finishes, and you will continue from there. Do not poll, sleep, or call session.messages to wait for it; carry on with other work or end your turn.';

const worktreeInputSchema = z.object({
  name: z.json().optional(),
  branchName: z.json().optional(),
  startRef: z.json().optional(),
  existingBranch: z.json().optional(),
});

const positiveInteger = (value: ControlInput['limit'], fallback: number, field: string): number => {
  if (value === undefined || value === null) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new OhPiChamberControlError(`${field} must be a positive integer`, 400);
  }
  return number;
};

const sessionOptions = (input: ControlInput): CapturedSendOptions => {
  const model = input.model === undefined ? null : parseModel(input.model);
  return {
    providerId: model?.providerID ?? null,
    modelId: model?.modelID ?? null,
    agentId: asNonEmptyString(input.agent) || null,
    variant: asNonEmptyString(input.variant) || null,
    reasoningEffort: thinkingLevelToReasoningEffort(model?.thinkingLevel),
  };
};

const sessionPromptRequest = (input: ControlInput): PromptRequest => ({
  input: {
    text: isString(input.prompt) ? input.prompt.trim() : '',
    attachments: [],
    context: [],
  },
  options: sessionOptions(input),
});

const sessionKindFromMetadata = (metadata: SessionMetadata | JsonValue | null | undefined): string | null => {
  const parsed = z.object({ ohpichamber: z.object({ kind: z.string() }) }).safeParse(metadata);
  return parsed.success ? parsed.data.ohpichamber.kind : null;
};

type SessionDependencies = Pick<OhPiChamberControlDependencies,
  'sessionService' | 'readSettingsFromDiskMigrated' | 'updateSessionMetadata' | 'isWorktreePinned'
  | 'chatRoots' | 'dispatchResults' | 'archiveStore' | 'sleep' | 'now'
>;

export const createSessionActions = (
  {
    sessionService,
    readSettingsFromDiskMigrated,
    updateSessionMetadata = null,
    isWorktreePinned = async () => false,
    chatRoots = [],
    dispatchResults = null,
    archiveStore = null,
    sleep = (duration: number) => new Promise<void>((resolve) => setTimeout(resolve, duration)),
    now = Date.now,
  }: SessionDependencies,
  { resolveWorkspaceFor, resolveReadScope }: Pick<ReturnType<typeof createControlScopes>, 'resolveWorkspaceFor' | 'resolveReadScope'>,
  folders: ReturnType<typeof createSessionFolderActions>,
) => {
  const { sessionStatus, sessionMessages } = createSessionHistory(sessionService);
  const waitForIdle = createSessionWait({ sessionStatus, sessionMessages, now, sleep });

  const archivedAt = async (sessionID: string | undefined): Promise<number | null> => {
    if (!archiveStore || !sessionID) return null;
    return (await archiveStore.archivedAt(sessionID)) ?? null;
  };

  const setWorkState = async (
    input: ControlInput,
    contextDirectory: ControlInput['directory'],
    contextSessionId: string | null | undefined,
    state: 'open' | 'done',
  ) => {
    if (!updateSessionMetadata) throw new OhPiChamberControlError('Changing In work is not available on this server', 503);
    const { enabled: sessionWorkOn, pinnedInWork } = readWorkSettings(await readSettingsFromDiskMigrated());
    if (!sessionWorkOn) throw new OhPiChamberControlError('In work is turned off in Settings', 409);
    const sessionId = asNonEmptyString(input.sessionId) || asNonEmptyString(contextSessionId);
    if (!sessionId) throw new OhPiChamberControlError('sessionId is required', 400);
    const scope = await resolveReadScope(input, contextDirectory, contextSessionId, sessionId);
    const { session } = await sessionService.open(sessionId);
    const { metadata } = await sessionService.getMetadata(sessionId);
    if (state === 'open') {
      const directory = path.resolve(scope.cwd);
      const isChat = chatRoots.some((root) => directory === path.resolve(root) || directory.startsWith(`${path.resolve(root)}${path.sep}`));
      const kind = sessionKindFromMetadata(metadata);
      if (session?.sessionId !== sessionId || session.rootSessionId !== sessionId || isChat
        || (kind !== null && ['review', 'btw', 'scheduled'].includes(kind))) {
        throw new OhPiChamberControlError('Only root project sessions can be In work', 400);
      }
      if (await archivedAt(sessionId)) throw new OhPiChamberControlError('Archived sessions cannot be In work', 409);
      if (!pinnedInWork && (isPinnedMetadata(metadata) || await isWorktreePinned(scope.cwd))) {
        throw new OhPiChamberControlError('Pinned sessions and worktrees are kept out of In work by the sidebar setting', 409);
      }
    }
    const { changed } = await updateSessionMetadata(
      sessionId,
      (current) => userStatePatch(current, { state, now: now(), pinnedInWork }),
      { directory: scope.cwd },
    );
    return { sessionId, directory: scope.cwd, title: asNonEmptyString(session?.title), inWork: state === 'open', changed };
  };

  const assertReturnResult = (action: string, input: ControlInput, parentSessionID: string | null): void => {
    if (input.wait === true) throw new OhPiChamberControlError('returnResult cannot be combined with wait', 400);
    if (!dispatchResults) throw new OhPiChamberControlError('Returning a session result is not available on this server', 503);
    if (!parentSessionID) throw new OhPiChamberControlError('returnResult needs a calling session to deliver the result to', 400);
    if (!asNonEmptyString(input.prompt)) throw new OhPiChamberControlError('returnResult requires prompt', 400);
    if (action === 'session.send' && asNonEmptyString(input.sessionId) === parentSessionID) {
      throw new OhPiChamberControlError('returnResult cannot deliver a session\'s result to itself', 400);
    }
  };

  const scheduleResultDelivery = async (
    result: ControlSessionDispatchPayload & { sessionId: string },
    parentSessionID: string,
    dispatchedAt: number,
  ) => {
    const afterIdleId = result.baselineIdleRecordId;
    if (!dispatchResults || result.promptDispatched !== true) {
      return { status: 'not-scheduled', reason: 'The prompt was not dispatched, so there is no result to return.' };
    }
    try {
      const registration: Parameters<ControlDispatchResults['register']>[0] = {
        parentSessionId: parentSessionID,
        sessionId: result.sessionId,
        dispatchedAt,
      };
      if (afterIdleId !== undefined) registration.afterIdleId = afterIdleId;
      await dispatchResults.register(registration);
      return { status: 'pending', note: RESULT_PENDING_NOTE };
    } catch (error) {
      return {
        status: 'not-scheduled',
        reason: `The session runs, but its result will not be delivered: ${error instanceof Error ? error.message : String(error)}. Read it later with session.messages if the user asks.`,
      };
    }
  };

  const startSessionGoal = async (sessionID: string, input: ControlInput) => {
    if (input.goal !== true) return null;
    const objective = asNonEmptyString(input.prompt);
    if (!objective) throw new OhPiChamberControlError('goal requires prompt', 400);
    if (!sessionService.control) throw new OhPiChamberControlError('Native goal control is unavailable', 503);
    const validatedBudget = parseGoalTokenBudget(input.goalTokenBudget);
    const settings = await readSettingsFromDiskMigrated();
    const tokenBudget = validatedBudget ?? (settings?.sessionGoalDefaultBudgetEnabled === true ? settings.sessionGoalDefaultBudget : null) ?? null;
    const options = sessionPromptRequest(input).options;
    const goalOp: Parameters<NonNullable<ControlSessionService['control']>>[1] = {
      type: 'goal',
      op: 'create',
      objective,
      tokenBudget,
      variant: options.variant,
      reasoningEffort: options.reasoningEffort,
    };
    if (options.providerId) goalOp.providerId = options.providerId;
    if (options.modelId) goalOp.modelId = options.modelId;
    const result = await sessionService.control(sessionID, goalOp);
    if (!('type' in result) || result.type !== 'goal' || result.mode?.kind !== 'goal' || result.mode.status !== 'active') {
      throw new OhPiChamberControlError('Native goal acknowledgement is invalid', 502);
    }
    return { goalEnabled: true, goalTokenBudget: tokenBudget };
  };

  const executeSessionAction = async (
    action: string,
    input: ControlInput,
    contextDirectory: ControlInput['directory'],
    signal: AbortSignal | undefined,
    contextSessionId: string | null | undefined,
    contextScope: ControlOptions['contextScope'],
  ) => {
    if (input.wait !== undefined && !isBoolean(input.wait)) {
      throw new OhPiChamberControlError('wait must be a boolean', 400);
    }
    if (input.returnResult !== undefined && !isBoolean(input.returnResult)) {
      throw new OhPiChamberControlError('returnResult must be a boolean', 400);
    }
    if (input.timeout !== undefined && input.wait !== true) throw new OhPiChamberControlError('timeout requires wait', 400);
    if (input.lastAssistant === true && input.wait !== true) throw new OhPiChamberControlError('lastAssistant requires wait', 400);
    assertSingleScope(input);
    if (input.goalTokenBudget !== undefined && input.goal !== true) throw new OhPiChamberControlError('goalTokenBudget requires goal', 400);
    if (input.goal === true && !asNonEmptyString(input.prompt)) throw new OhPiChamberControlError('goal requires prompt', 400);
    if (input.goalTokenBudget !== undefined) parseGoalTokenBudget(input.goalTokenBudget);
    if (input.pullRequest !== undefined && action !== 'session.create') {
      throw new OhPiChamberControlError('pullRequest applies only to session.create', 400);
    }
    const sessionID = asNonEmptyString(input.sessionId);
    const parentSessionID = asNonEmptyString(contextSessionId);
    const returnResult = input.returnResult === true;
    if (returnResult) assertReturnResult(action, input, parentSessionID);
    const startedAt = now();
    let result: ControlSessionDispatchPayload;
    if (action === 'session.create') {
      const scope = await resolveWorkspaceFor(input, contextSessionId ?? '', asNonEmptyString(contextDirectory) ?? '');
      if (input.worktree !== undefined || input.branch !== undefined || input.startRef !== undefined || input.setUpstream !== undefined || input.pullRequest !== undefined) {
        throw new OhPiChamberControlError('Worktree and pull-request session creation are not supported by the native session manager', 400);
      }
      const createPayload: Parameters<ControlSessionService['create']>[0] = {
        projectId: scope.projectId,
        workspaceId: scope.workspaceId,
        options: sessionOptions(input),
      };
      const title = asNonEmptyString(input.title);
      if (title) createPayload.title = title;
      const place = await folders.prepare(input, parentSessionID, { create: scope }, contextScope);
      const created = await sessionService.create(createPayload);
      const canonicalSessionID = asNonEmptyString(created?.sessionId)
        || asNonEmptyString(created?.session?.sessionId)
        || asNonEmptyString(created?.session?.id)
        || asNonEmptyString(created?.id);
      if (!canonicalSessionID) throw new OhPiChamberControlError('Agent service returned no session id', 502);
      result = { ...created, sessionId: canonicalSessionID, promptDispatched: false, ...await place?.(canonicalSessionID) };
      const goal = await startSessionGoal(canonicalSessionID, input);
      if (goal) {
        result = { ...result, ...goal, promptDispatched: true };
      } else if (asNonEmptyString(input.prompt)) {
        const sent = await sessionService.send(canonicalSessionID, sessionPromptRequest(input));
        result = { ...result, ...sent, sessionId: canonicalSessionID, promptDispatched: true };
      }
    } else {
      if (!sessionID) throw new OhPiChamberControlError('sessionId is required', 400);
      await resolveReadScope(input, contextDirectory, contextSessionId, sessionID);
      if (action === 'session.send') {
        const goal = await startSessionGoal(sessionID, input);
        if (goal) result = { ...goal, sessionId: sessionID, promptDispatched: true };
        else result = { ...(await sessionService.send(sessionID, sessionPromptRequest(input))), sessionId: sessionID, promptDispatched: true };
      } else {
        const forkPayload: Parameters<ControlSessionService['fork']>[1] = {};
        const messageId = asNonEmptyString(input.messageId);
        if (messageId) forkPayload.messageId = messageId;
        result = await sessionService.fork(sessionID, forkPayload);
        const childSessionID = asNonEmptyString(result?.sessionId)
          || asNonEmptyString(result?.session?.sessionId)
          || asNonEmptyString(result?.session?.id)
          || asNonEmptyString(result?.id);
        if (!childSessionID) throw new OhPiChamberControlError('Agent service returned no forked session id', 502);
        result = { ...result, sessionId: childSessionID, promptDispatched: false };
        const goal = await startSessionGoal(childSessionID, input);
        if (goal) {
          result = { ...result, ...goal, promptDispatched: true };
        } else if (asNonEmptyString(input.prompt)) {
          const sent = await sessionService.send(childSessionID, sessionPromptRequest(input));
          result = { ...result, ...sent, sessionId: childSessionID, promptDispatched: true };
        }
      }
    }
    const canonicalSessionID = asNonEmptyString(result?.sessionId)
      || asNonEmptyString(result?.run?.sessionId)
      || asNonEmptyString(result?.session?.sessionId)
      || asNonEmptyString(result?.session?.id);
    if (!canonicalSessionID) throw new OhPiChamberControlError('Agent service returned no session id', 502);
    const { baselineAssistantMessageId, baselineIdleRecordId: _baselineIdle, ...cleanFields } = result;
    const normalizedResult = { ...cleanFields, sessionId: canonicalSessionID, promptDispatched: result.promptDispatched === true };
    if (returnResult && parentSessionID) {
      return {
        ...normalizedResult,
        resultDelivery: await scheduleResultDelivery({ ...result, sessionId: canonicalSessionID }, parentSessionID, startedAt),
      };
    }
    if (input.wait !== true) {
      return normalizedResult;
    }
    const status = await waitForIdle({
      sessionID: canonicalSessionID,
      timeoutMs: normalizeWaitTimeoutMs(input.timeout),
      requireActivity: result.promptDispatched === true,
      baselineMessageID: baselineAssistantMessageId,
      startedAt,
      signal,
    });
    const finalResult: typeof normalizedResult & { sessionStatus: typeof status; lastAssistantMessage?: TextMessage | null } = {
      ...normalizedResult,
      sessionStatus: status,
    };
    if (input.lastAssistant === true) {
      finalResult.lastAssistantMessage = (await sessionMessages(canonicalSessionID, 'assistant', 1))[0] || null;
    }
    return finalResult;
  };

  const moveToWorktree = async (input: ControlInput, options: ControlOptions) => {
    assertSingleScope(input);
    if (!sessionService?.moveToWorktree) {
      throw new OhPiChamberControlError('Moving a session into a worktree is unavailable on this server', 501);
    }
    const sessionID = asNonEmptyString(input.sessionId) || asNonEmptyString(options.contextSessionId);
    if (!sessionID) throw new OhPiChamberControlError('sessionId is required', 400);
    const parsedWorktree = worktreeInputSchema.safeParse(input.worktree);
    const worktree = parsedWorktree.success ? parsedWorktree.data : {};
    const worktreePayload: Parameters<NonNullable<ControlSessionService['moveToWorktree']>>[1]['worktree'] = {};
    const name = asNonEmptyString(worktree.name);
    const branchName = asNonEmptyString(worktree.branchName);
    const startRef = asNonEmptyString(worktree.startRef);
    const existingBranch = asNonEmptyString(worktree.existingBranch);
    if (name) worktreePayload.name = name;
    if (branchName) worktreePayload.branchName = branchName;
    if (startRef) worktreePayload.startRef = startRef;
    if (existingBranch) worktreePayload.existingBranch = existingBranch;
    const carry = Array.isArray(input.carry) ? input.carry : [];
    const place = await folders.prepare(input, options.contextSessionId, { move: sessionID }, options.contextScope);
    const moved = await sessionService.moveToWorktree(
      sessionID,
      { worktree: worktreePayload, carry },
      { contextSessionId: options.contextSessionId },
    );
    if (!place || !isRecord(moved)) return moved;
    return { ...moved, ...await place(sessionID) };
  };

  const readSession = async (
    action: string,
    input: ControlInput,
    contextDirectory: ControlInput['directory'],
    options: ControlOptions,
  ) => {
    const sessionID = asNonEmptyString(input.sessionId);
    if (action === 'session.list') {
      const limit = positiveInteger(input.limit, 10, 'limit');
      const scope = await resolveWorkspaceFor(input, options.contextSessionId ?? '', asNonEmptyString(contextDirectory) ?? '');
      const listing = await sessionService.list(scope.workspaceId);
      const rawSessions = Array.isArray(listing?.items) ? listing.items : [];
      let sessions = await Promise.all(rawSessions.map(async (session) => {
        const archived = await archivedAt(session?.sessionId || session?.id);
        return archived ? { ...session, archivedAt: archived } : { ...session, archivedAt: undefined };
      }));
      if (input.all !== true) sessions = sessions.filter((session) => !session.archivedAt);
      const sliced = sessions.slice(0, limit);
      if (input.withStatus === true) {
        return {
          sessions: sliced.map((session) => ({ ...session, status: asPublicStatus(session.runtimeStatus) })),
          limit,
          archived: input.all === true ? 'included' : 'excluded',
        };
      }
      return { sessions: sliced, limit, archived: input.all === true ? 'included' : 'excluded' };
    }
    if (!sessionID) throw new OhPiChamberControlError('sessionId is required', 400);
    const scope = await resolveReadScope(input, contextDirectory, options.contextSessionId, sessionID);
    if (!scope?.cwd) throw new OhPiChamberControlError('Session scope is missing cwd', 500);
    if (action === 'session.status') {
      return { sessionId: sessionID, sessionStatus: await sessionStatus(sessionID) };
    }
    if (action === 'session.messages') {
      if (input.timeout !== undefined && input.wait !== true) throw new OhPiChamberControlError('timeout requires wait', 400);
      const role = input.lastAssistant === true ? 'assistant' : (asNonEmptyString(input.role) || 'all');
      if (!['all', 'user', 'assistant'].includes(role)) throw new OhPiChamberControlError('role must be all, user, or assistant', 400);
      const last = input.last === true || input.lastAssistant === true;
      if (input.all === true && (last || input.limit !== undefined)) throw new OhPiChamberControlError('all cannot be combined with last or limit', 400);
      if (last && input.limit !== undefined) throw new OhPiChamberControlError('last cannot be combined with limit', 400);
      const currentStatus = input.wait === true
        ? await waitForIdle({ sessionID, timeoutMs: normalizeWaitTimeoutMs(input.timeout), requireActivity: false, startedAt: now(), baselineMessageID: undefined, signal: options.signal })
        : await sessionStatus(sessionID);
      const limit = input.all === true ? undefined : (last ? 1 : positiveInteger(input.limit, 10, 'limit'));
      return { sessionId: sessionID, role, sessionStatus: currentStatus, messages: await sessionMessages(sessionID, role, limit) };
    }
    throw new OhPiChamberControlError(`Unsupported OhPiChamber action: ${action || 'missing'}`, 400);
  };

  return { executeSessionAction, moveToWorktree, readSession, setWorkState };
};
