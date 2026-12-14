import { copyFile, mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { formatBytes, isProbablyBinary } from '@oh-my-pi/pi-utils';
import { USER_INTERRUPT_LABEL } from '@oh-my-pi/pi-coding-agent/session/messages';
import type { PromptOptions } from '@oh-my-pi/pi-coding-agent/session/agent-session-types';
import type { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import { MAGIC_KEYWORDS, type MagicKeywordContext } from '@oh-my-pi/pi-coding-agent/modes/magic-keywords';
import { containsMagicKeyword } from '@oh-my-pi/pi-coding-agent/session/magic-keywords';
import { parseTurnBudget } from '@oh-my-pi/pi-coding-agent/modes/turn-budget';
import { cfgDefaultThinkingLevel } from '@oh-my-pi/pi-coding-agent/session/settings';
import { newSessionThinkingLevel, parseConfiguredThinkingLevel } from '@oh-my-pi/pi-coding-agent/thinking/levels';
import type { CapturedSendOptions, Run } from '@ohpichamber/agent-contract';
import type { WorkerOperation, WorkerOperationResult } from '../protocol.ts';
import { ProjectionError } from '../projection/journal.ts';
import { resolveLocalRoot } from '@oh-my-pi/pi-coding-agent/internal-urls';
import type { SessionRuntime } from './session-runtime.ts';

export type SelectionOwner = Pick<SessionRuntime,
  | 'session' | 'modeController' | 'lastSelectedOptions' | 'catalogs' | 'admission'
  | 'defaultToolNames' | 'defaultMountedNames' | 'defaultRegisteredNames'
>;

type PromptOwner = SelectionOwner & Pick<SessionRuntime,
  | 'projection' | 'closed' | 'failed' | 'preparation'
  | 'skillsApplying' | 'queuedContext' | 'sessionId' | 'continuationPending' | 'stopAutoTitle'
  | 'suggestionDriver' | 'pendingTitleInput' | 'emit' | 'promptTask' | 'bind' | 'cancellingRunId'
  | 'scheduleAutoTitle' | 'planRevision' | 'interaction'
>;

/** A text attachment under these bounds is inlined into the prompt instead of handed off by path. */
const MAX_INLINE_ATTACHMENT_BYTES = 256 * 1024;
/** Replace every character that could escape or break a `local://` name; the slash-free result stays one segment. */
const SAFE_ATTACHMENT_NAME = /[^A-Za-z0-9._-]/g;

/**
 * Copy a Host-resolved attachment into the session's own `local://` scratch
 * root and return its root-relative path.
 *
 * OMP serves `local://` at read tier and enforces containment on resolve, so
 * the model can `read` it without a private Host absolute path ever entering
 * the prompt or the canonical DTO. The Host bytes are copied, never moved:
 * the attachment store keeps owning its own file.
 */
async function materializeAttachmentForRead(
  manager: SessionManager,
  sourcePath: string,
  attachment: { attachmentId: string; name: string },
): Promise<string> {
  const rootCandidate = resolveLocalRoot({
    getArtifactsDir: () => manager.getArtifactsDir(),
    getSessionId: () => manager.getSessionId(),
  });
  await mkdir(rootCandidate, { recursive: true, mode: 0o700 });
  const localRoot = await realpath(rootCandidate);
  const safeName = attachment.name.replace(SAFE_ATTACHMENT_NAME, '_').replace(/^\.+/, '_') || 'attachment';
  const relativeName = `attachments/${attachment.attachmentId}-${safeName}`;
  const target = join(localRoot, relativeName);
  // `local://` is root-relative; a private absolute path is never published.
  const relativePath = relative(localRoot, target).split(sep).join('/');
  if (relativePath.startsWith('..') || isAbsolute(relativePath)) throw new ProjectionError(400, 'INVALID_REQUEST', 'Attachment cannot be placed in the session scratch space');
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await copyFile(sourcePath, target);
  return relativePath;
}

type PromptOperation = Extract<WorkerOperation, { type: 'prompt' | 'steer' | 'follow-up' }>;
export type PreparedPrompt = { text: string; options: PromptOptions; context: Parameters<SessionManager['appendMessage']>[0][] };

export async function selectOptions(owner: SelectionOwner, options: CapturedSendOptions, fresh = false): Promise<void> {
  // Root options select only the model and thinking effort; OMP owns root tools.
  const mode = owner.modeController.mode();
  const persistent = options.reasoningEffort === 'persistent' || options.variant === 'persistent';
  const persistentActive = () => owner.session.configuredThinkingLevel() === 'persistent'
    && owner.session.getAvailableEffortSelectors().some(level => level === 'persistent');
  if (mode.kind === 'plan' && mode.status === 'active') {
    if (persistent && !persistentActive()) throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Persistent reasoning is unavailable for the active plan');
    return;
  }
  const fallback = owner.session.model ? { providerId: owner.session.model.provider, modelId: owner.session.model.id } : null;
  const providerId = options.providerId ?? fallback?.providerId;
  const modelId = options.modelId ?? fallback?.modelId;
  if (!providerId || !modelId) throw new ProjectionError(422, 'MODEL_UNAVAILABLE', 'Selected model is unavailable');
  const optionsKey = JSON.stringify({ providerId, modelId, variant: options.variant, reasoningEffort: options.reasoningEffort, agentId: options.agentId });
  const previous = owner.lastSelectedOptions;
  if (previous?.key === optionsKey && owner.session.isStreaming) {
    if (persistent && !persistentActive()) throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Persistent reasoning is unavailable for the active turn');
    return;
  }
  const modelsFileStamp = owner.catalogs.models.modelsFileStamp();
  if (previous?.key === optionsKey && previous.modelsFileStamp === modelsFileStamp
    && (!persistent || (previous.snapshot === owner.session.modelRegistry.catalogRevision
      && providerId === fallback?.providerId && modelId === fallback.modelId && persistentActive()))) return;
  const selected = await owner.catalogs.resolveSelection({ providerId, modelId }, { variant: options.variant, reasoningEffort: options.reasoningEffort });
  const snapshot = owner.session.modelRegistry.catalogRevision;
  await owner.session.setModelTemporary(selected.nativeModel);
  if (selected.reasoningEffort !== null || options.variant !== null || options.reasoningEffort !== null) {
    const effort = owner.session.getAvailableEffortSelectors().find(selector => selector === (selected.reasoningEffort ?? 'off'));
    if (effort === undefined && selected.nativeModel.reasoning) {
      throw new ProjectionError(422, persistent ? 'UNSUPPORTED_CAPABILITY' : 'MODEL_UNAVAILABLE', 'Selected model effort is unavailable');
    }
    if (effort !== undefined) owner.session.setThinkingLevel(effort);
  } else if (fresh && (providerId !== fallback?.providerId || modelId !== fallback.modelId)) {
    const initialLevel = newSessionThinkingLevel(owner.session.model, undefined, cfgDefaultThinkingLevel.get(owner.session.settings));
    owner.session.setThinkingLevel(initialLevel);
    if (initialLevel === 'persistent' && !persistentActive()) throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Persistent reasoning is unavailable for this session');
  }
  if (persistent && !persistentActive()) throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Persistent reasoning could not be applied');
  const profile = options.agentId ? await owner.catalogs.agents.profile(options.agentId) : null;
  if (profile && profile.allowedTools !== null) {
    const available = owner.session.getAllToolInfos();
    if (profile.allowedTools.some(name => !available.some(tool => tool.name === name))) throw new ProjectionError(422, 'UNSUPPORTED_CAPABILITY', 'Selected profile tool is unavailable');
    await owner.session.setActiveToolsByName([...profile.allowedTools]);
  } else if (owner.admission.profile) {
    await owner.session.restoreNonMCPToolPresentation(owner.defaultToolNames, owner.defaultMountedNames, owner.defaultRegisteredNames);
  }
  owner.admission.profile = profile;
  owner.lastSelectedOptions = { key: optionsKey, modelsFileStamp, snapshot };
}

async function prepare(owner: PromptOwner, operation: PromptOperation): Promise<PreparedPrompt> {
  const { input, options } = operation.request;
  await selectOptions(owner, options);
  let text = input.text;
  const contextMessages: PreparedPrompt['context'] = [];
  const turnBudget = parseTurnBudget(text);
  owner.session.sessionManager.beginTurnBudget(turnBudget?.total ?? null, turnBudget?.hard ?? false);
  for (const keyword of MAGIC_KEYWORDS) {
    if (!containsMagicKeyword(text, keyword.word)) continue;
    if (keyword.id === 'ultrathink' && owner.session.configuredThinkingLevel() !== 'persistent') {
      const targetLevel = parseConfiguredThinkingLevel('xhigh');
      if (targetLevel) await owner.session.setThinkingLevel(targetLevel);
    }
    const magicContext: MagicKeywordContext = {
      tools: owner.session.getEnabledToolNames(),
      scoutAvailable: true,
      evalTools: true,
      py: true,
      js: true,
      freshAgents: false,
      perCallModel: false,
    };
    if (keyword.requires.every(tool => magicContext.tools.includes(tool))) {
      contextMessages.push({
        role: 'custom',
        customType: `${keyword.id}-notice`,
        content: keyword.notice(magicContext),
        display: false,
        attribution: 'user',
        timestamp: Date.now(),
      });
    }
  }
  const invocation = /^\/skill:([^\s]+)(?:\s+([\s\S]*))?$/.exec(text);
  if (invocation) text = await owner.catalogs.skills.preparePrompt(invocation[1]!, invocation[2] ?? '');
  for (const context of input.context) {
    // A user-requested skill expansion stays a developer instruction. Captured
    // context and user pins travel as hidden user text: plain OMP never sees
    // app-authored custom/developer messages for them.
    if (context.kind === 'instruction') contextMessages.push({ role: 'developer' as const, content: context.text, timestamp: Date.now() });
    else if (context.text) contextMessages.push({ role: 'user' as const, content: context.text, synthetic: true, timestamp: Date.now() });
  }
  const images: NonNullable<PromptOptions['images']> = [];
  for (const attachment of input.attachments) {
    const reference = operation.attachments?.find(item => item.attachmentId === attachment.attachmentId);
    if (!reference) throw new ProjectionError(400, 'INVALID_REQUEST', 'Attachment has no Host-resolved file');
    if (attachment.mediaType.startsWith('image/')) {
      images.push({ type: 'image', data: (await readFile(reference.path)).toString('base64'), mimeType: attachment.mediaType });
      continue;
    }
    // Inlinable text travels as delimited context: OMP renders a
    // `fileMention` as `<file path="…">…</file>`. A binary or oversized
    // attachment instead becomes a usable `read` target — never a rejection,
    // and never a private Host absolute path: the copy lands in the session's
    // own `local://` scratch root, which OMP serves at read tier and
    // containment-checks on resolve.
    const { size } = await stat(reference.path);
    const binary = await isProbablyBinary(reference.path);
    if (!binary && size <= MAX_INLINE_ATTACHMENT_BYTES) {
      // The size gate above already bounds this; a slice would silently hand
      // the model a truncated file it believes is complete.
      const content = await readFile(reference.path, 'utf8');
      contextMessages.push({ role: 'fileMention', files: [{ path: attachment.name, content }], timestamp: Date.now() });
      continue;
    }
    const relativePath = await materializeAttachmentForRead(owner.session.sessionManager, reference.path, attachment);
    const reason = binary ? 'binary file' : 'too large';
    contextMessages.push({
      role: 'fileMention',
      files: [{
        path: `local://${relativePath}`,
        content: `(skipped auto-read: ${reason}, ${formatBytes(size)}). Read this file to inspect it.`,
        byteSize: size,
        skippedReason: binary ? 'binary' : 'tooLarge',
      }],
      timestamp: Date.now(),
    });
  }
  if (operation.type === 'prompt') {
    for (const message of contextMessages) {
      // Keep every native role in the same ordered transcript path; nextTurn can
      // buffer custom messages while a previous terminal turn is still unwinding.
      owner.session.agent.appendMessage(message);
      owner.session.sessionManager.appendMessage(message);
    }
  }
  await owner.session.sessionManager.flush();
  return { text, options: { throwOnDrop: true, images, runCommands: false, expandPromptTemplates: false }, context: contextMessages };
}

export async function runPromptOperation(
  owner: PromptOwner,
  operation: Extract<WorkerOperation, { type: 'steer' | 'follow-up' | 'prompt' | 'abort' }>,
): Promise<WorkerOperationResult> {
  switch (operation.type) {
    case 'steer': case 'follow-up': {
      const requestedRunId = owner.projection.activeRun()?.runId;
      const assertStreaming = () => {
        if (owner.closed || owner.failed) throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Worker session is unavailable');
        if (!requestedRunId || owner.projection.activeRun()?.runId !== requestedRunId || !owner.session.isStreaming) throw new ProjectionError(404, 'RUN_NOT_FOUND', 'A live streaming run is required');
      };
      assertStreaming();
      if (owner.preparation) throw new ProjectionError(409, 'COMMAND_IN_FLIGHT', 'Prompt preparation is already in progress');
      if (owner.skillsApplying || !owner.admission.skillsAvailable) throw new ProjectionError(503, 'SKILL_APPLY_FAILED', 'Native skills must be applied before streaming admission');
      owner.preparation = prepare(owner, operation);
      try {
        const prepared = await owner.preparation;
        assertStreaming();
        let acceptedAt: number | undefined;
        let messageId: string | undefined;
        const streamingBehavior = operation.type === 'steer' ? 'steer' : 'followUp';
        const dispatched = await owner.session.prompt(prepared.text, {
          ...prepared.options, streamingBehavior,
          // prompt() yields before dispatch; this option is read synchronously at native dispatch.
          // Enforce the live-run contract there too instead of accidentally starting an idle turn.
          get expandPromptTemplates() { assertStreaming(); return false; },
          onPromptAdmitted: () => {
            const queue = streamingBehavior === 'steer' ? owner.session.agent.peekSteeringQueue() : owner.session.agent.peekFollowUpQueue();
            const queued = queue.at(-1);
            if (!queued || queued.role !== 'user') throw new ProjectionError(503, 'INTERNAL_ERROR', 'Native queued user message is unavailable');
            if (prepared.context.length > 0) owner.queuedContext.set(queued, prepared.context);
            messageId = owner.projection.admitQueuedPrompt(queued, operation.request.input.attachments, operation.request.input.context, operation.correlationId);
            acceptedAt = Date.now();
          },
        });
        if (!dispatched || acceptedAt === undefined || !messageId) throw new ProjectionError(409, 'COMMAND_IN_FLIGHT', 'Native streaming prompt was not admitted');
        return operation.type === 'steer'
          ? { type: 'steer', ack: { sessionId: owner.sessionId, runId: requestedRunId!, acceptedAt, messageId, queuedAt: acceptedAt } }
          : { type: 'follow-up', ack: { sessionId: owner.sessionId, followUpId: messageId, acceptedAt } };
      } finally { owner.preparation = undefined; }
    }
    case 'prompt': {
      if (owner.preparation || owner.projection.activeRun() || owner.continuationPending) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
      if (owner.skillsApplying || !owner.admission.skillsAvailable) throw new ProjectionError(503, 'SKILL_APPLY_FAILED', 'Native skills must be successfully applied before prompt admission');
      await owner.stopAutoTitle();
      owner.suggestionDriver.cancel();
      owner.preparation = prepare(owner, operation);
      let prepared: PreparedPrompt;
      try { prepared = await owner.preparation; }
      finally { owner.preparation = undefined; }
      if (owner.closed || owner.failed) throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Worker session is unavailable');
      if (owner.skillsApplying || !owner.admission.skillsAvailable) throw new ProjectionError(503, 'SKILL_APPLY_FAILED', 'Native skills changed during prompt preparation');
      owner.pendingTitleInput = operation.request.input.text.trim() || owner.pendingTitleInput;
      owner.emit(owner.projection.beginRun(operation.runId, Date.now(), operation.request.input.attachments, operation.request.input.context));
      const run = owner.projection.activeRun();
      if (!run) throw new ProjectionError(503, 'INTERNAL_ERROR', 'Run admission failed');
      const accepted: Run = { ...run };
      owner.promptTask = owner.session.prompt(prepared.text, prepared.options).then(async dispatched => {
        if (dispatched) await owner.session.waitForRunEnd();
        await owner.bind();
        if (!dispatched) {
          owner.emit(owner.cancellingRunId === operation.runId
            ? owner.projection.cancelRun(Date.now()) : owner.projection.completeRun(Date.now()));
          owner.scheduleAutoTitle();
        }
      }).catch(() => {
        owner.emit(owner.cancellingRunId === operation.runId
          ? owner.projection.cancelRun(Date.now()) : owner.projection.failRun('Agent execution failed', Date.now()));
        owner.scheduleAutoTitle();
      });
      return { type: 'prompt', run: accepted };
    }
    case 'abort': {
      const run = owner.projection.activeRun();
      if (!run || run.runId !== operation.runId) throw new ProjectionError(404, 'RUN_NOT_FOUND', 'Run not found');
      owner.modeController.stopForHostAbort();
      owner.planRevision++;
      owner.cancellingRunId = operation.runId;
      await owner.stopAutoTitle();
      owner.suggestionDriver.cancel();
      owner.interaction.cancelAll();
      owner.session.abortCompaction();
      await owner.session.abort({ reason: USER_INTERRUPT_LABEL });
      await owner.promptTask;
      await owner.bind();
      owner.emit(owner.projection.cancelRun(Date.now(), operation.runId));
      owner.cancellingRunId = undefined;
      owner.scheduleAutoTitle();
      // finish() mutates this exact record; a newer run may have started, but this settled record stays detached.
      if (run.finishedAt === undefined || run.status === 'running' || run.status === 'pending') {
        throw new ProjectionError(503, 'INTERNAL_ERROR', 'Run cancellation did not settle');
      }
      const settled: Run = { runId: run.runId, sessionId: run.sessionId, origin: run.origin, status: run.status, createdAt: run.createdAt, finishedAt: run.finishedAt };
      if (run.error !== undefined) settled.error = run.error;
      return { type: 'abort', run: settled };
    }
  }
}
