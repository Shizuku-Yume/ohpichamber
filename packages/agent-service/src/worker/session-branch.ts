import { ChangeJournal } from '@oh-my-pi/pi-coding-agent/commit/selective/journal';
import type { AssistantMessage } from '@oh-my-pi/pi-ai';
import { SessionBranchRequestSchema, type SessionBranchRequest, type TurnDiff } from '@ohpichamber/agent-contract';
import type { WorkerOperation, WorkerOperationResult } from '../protocol.ts';
import { ProjectionError } from '../projection/journal.ts';
import { BRANCH_TYPE, resolveCanonicalMessage, selectedBranchRevert, type BranchSelection } from './projection.ts';
import { failedTurnDiff, mutationEvidenceInMessages, readTurnDiffArtifacts, TurnDiffNotFoundError } from '../sessions/turn-diff.ts';
import type { SessionRuntime } from './session-runtime.ts';

type BranchOwner = Pick<SessionRuntime,
  | 'preparation' | 'projection' | 'session' | 'controllingBranch' | 'promptTask' | 'bind' | 'closed'
  | 'failed' | 'sessionId' | 'syncTodoAutoClear' | 'seed' | 'interaction' | 'modeController' | 'fail'
  | 'suggestionDriver' | 'stopAutoTitle' | 'btw' | 'adoptBtwBranch' | 'binding' | 'cwd'
>;

export async function selectBranch(owner: BranchOwner, input: SessionBranchRequest): Promise<Extract<WorkerOperationResult, { type: 'branch' }>> {
  const request = SessionBranchRequestSchema.parse(input);
  if (owner.preparation || owner.projection.activeRun() || owner.session.isRunActive) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
  owner.controllingBranch = true;
  const manager = owner.session.sessionManager;
  let previousLeaf: string | null = manager.getLeafId();
  let previousRevert: BranchSelection | null = null;
  let navigated = false;
  let navigationStarted = false;
  try {
    await owner.promptTask;
    await owner.bind();
    if (owner.closed || owner.failed) throw new ProjectionError(503, 'SERVICE_UNAVAILABLE', 'Worker session is unavailable');
    if (owner.preparation || owner.projection.activeRun() || owner.session.isRunActive) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
    const before = owner.projection.seed();
    if (before.branch.branchId !== request.branchId || before.branch.branchVersion !== request.branchVersion) {
      throw new ProjectionError(409, 'SESSION_BRANCH_CONFLICT', 'The selected branch has changed');
    }
    previousLeaf = manager.getLeafId();
    previousRevert = selectedBranchRevert(manager.getBranch());
    if (request.action === 'revert' && previousRevert?.revertedMessageId === request.messageId) {
      throw new ProjectionError(409, 'COMMAND_IN_FLIGHT', 'Native tree navigation was not committed');
    }
    const targetId = request.action === 'revert'
      ? resolveCanonicalMessage(manager, owner.sessionId, request.messageId, true) : previousRevert?.restoreLeafId;
    if (!targetId || targetId === previousLeaf) {
      throw new ProjectionError(409, !targetId ? 'SESSION_BRANCH_CONFLICT' : 'COMMAND_IN_FLIGHT',
        !targetId ? 'The requested branch selection is unavailable' : 'Native tree navigation was not committed');
    }
    const targetMessage = request.action === 'revert' ? before.messages.find(message => message.messageId === request.messageId) : undefined;
    navigationStarted = true;
    const navigation = await owner.session.navigateTree(targetId, { summarize: false, allowAskReopen: false });
    navigated = manager.getLeafId() !== previousLeaf;
    if (navigation.cancelled || navigation.aborted || navigation.reopenAsk || !navigated) {
      throw new ProjectionError(409, 'COMMAND_IN_FLIGHT', 'Native tree navigation was not committed');
    }
    if (request.action === 'revert') {
      const targetEntry = manager.getEntry(targetId);
      let peeled = false;
      if (targetEntry?.parentId && manager.getLeafId() === targetEntry.parentId) {
        for (; ;) {
          const leafId = manager.getLeafId();
          if (!leafId) break;
          const leaf = manager.getEntry(leafId);
          if (!leaf) break;
          const message = leaf.type === 'message' ? leaf.message : undefined;
          const companion = message !== undefined
            ? (message.role === 'user' && message.synthetic === true)
            || message.role === 'fileMention'
            || message.role === 'developer'
            || message.role === 'custom'
            : leaf.type === 'custom' && leaf.customType === 'date-cwd-reminder';
          if (!companion) break;
          peeled = true;
          if (leaf.parentId) manager.branch(leaf.parentId);
          else { manager.resetLeaf(); break; }
        }
      }
      if (peeled) owner.session.replaceMessagesFromSessionContext(owner.session.buildDisplaySessionContext().messages);
    }
    await manager.appendEntriesAtomically(() => manager.appendCustomEntry(BRANCH_TYPE, {
      restoreLeafId: request.action === 'revert' ? previousRevert?.restoreLeafId ?? previousLeaf : null,
      revertedMessageId: request.action === 'revert' ? request.messageId : null,
    }));
    owner.projection.resetSelection();
    owner.syncTodoAutoClear();
    const seed = owner.seed();
    owner.interaction.cancelAll();
    return {
      type: 'branch', seed, result: {
        sessionId: owner.sessionId, branch: seed.branch,
        draft: navigation.editorText === undefined ? null : {
          text: owner.projection.publicText(navigation.editorText),
          attachments: targetMessage?.parts.flatMap(part => part.type === 'attachment'
            ? [{ attachmentId: part.attachmentId, mediaType: part.mediaType, name: part.name, size: part.size, uri: part.uri }] : []) ?? []
        },
      }
    };
  } catch (error) {
    if (navigationStarted && (navigated || manager.getLeafId() !== previousLeaf)) {
      owner.interaction.cancelAll();
      try {
        if (previousLeaf === null) manager.resetLeaf(); else await owner.session.navigateTree(previousLeaf, { summarize: false, allowAskReopen: false });
        await manager.appendEntriesAtomically(() => manager.appendCustomEntry(BRANCH_TYPE, previousRevert ?? { restoreLeafId: null, revertedMessageId: null }));
        owner.projection.resetSelection();
        owner.syncTodoAutoClear();
        await owner.modeController.restore();
        await owner.modeController.goal.reconcile();
      } catch {
        owner.fail();
        throw new ProjectionError(503, 'SESSION_RESTORE_FAILED', 'The prior native branch selection could not be persisted');
      }
    }
    if (error instanceof ProjectionError) throw error;
    throw new ProjectionError(409, 'COMMAND_IN_FLIGHT', error instanceof Error ? error.message : 'Native tree navigation was not committed');
  } finally { owner.controllingBranch = false; }
}

export async function runBranchOperation(
  owner: BranchOwner,
  operation: Extract<WorkerOperation, { type: 'btw.ask' | 'btw.cancel' | 'btw.branch' | 'turn.diff' }>,
): Promise<WorkerOperationResult> {
  switch (operation.type) {
    case 'btw.ask': {
      owner.suggestionDriver.cancel();
      await owner.stopAutoTitle();
      if (!owner.session.isRunActive) {
        await owner.promptTask;
        await owner.bind();
      }
      const record = await owner.btw.ask(operation.question, operation.recordId);
      return { type: 'btw.ask', recordId: record.id };
    }
    case 'btw.cancel':
      return { type: 'btw.cancel', cancelled: owner.btw.cancel(operation.recordId) };
    case 'btw.branch': {
      if (owner.controllingBranch) throw new ProjectionError(409, 'COMMAND_IN_FLIGHT', 'Native branch selection is in progress');
      if (owner.preparation || owner.projection.activeRun() || owner.session.isRunActive) throw new ProjectionError(409, 'RUN_ACTIVE', 'A run is already active');
      const history = await owner.btw.history();
      const record = history.find(r => r.id === operation.recordId);
      if (!record) throw new ProjectionError(404, 'SESSION_NOT_FOUND', `BTW record not found: ${operation.recordId}`);
      const currentLeafId = owner.session.sessionManager.getLeafId() ?? '';
      if (record.status !== 'complete') {
        throw new ProjectionError(400, 'INVALID_REQUEST', 'Cannot branch from an incomplete /btw question');
      }
      const branch = owner.session.sessionManager.getBranch();
      const recordIndex = branch.findIndex(entry => entry.id === record.leafId);
      if (!currentLeafId || recordIndex < 0 || branch.slice(recordIndex + 1).some(entry => entry.type !== 'model_usage')) {
        throw new ProjectionError(409, 'SESSION_BRANCH_CONFLICT', 'Session branch changed since /btw started');
      }
      const assistantMessage: AssistantMessage = {
        role: 'assistant',
        content: [{ type: 'text', text: record.answer }],
        api: 'chat',
        provider: owner.session.model?.provider ?? 'native',
        model: owner.session.model?.id ?? 'native',
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'stop',
        timestamp: Date.now(),
      };
      const branchRes = await owner.session.branchFromBtw(record.question, assistantMessage, currentLeafId, owner.session.sessionManager.getSessionId());
      if (branchRes.cancelled) throw new ProjectionError(409, 'COMMAND_IN_FLIGHT', 'Branching from /btw was cancelled');
      const newSessionId = owner.adoptBtwBranch(branchRes.sessionFile);
      await owner.session.sessionManager.flush();
      const seed = owner.seed();
      return {
        type: 'btw.branch',
        sessionFile: branchRes.sessionFile,
        sessionId: newSessionId,
        rootSessionId: newSessionId,
        branch: seed.branch,
        seed,
      };
    }
    case 'turn.diff': {
      await owner.binding;
      const artifactsDir = owner.session.sessionManager.getArtifactsDir();
      if (artifactsDir !== null) {
        await ChangeJournal.at(artifactsDir).flush().catch(() => { });
      }
      let diff: TurnDiff;
      try {
        const seed = owner.projection.seed();
        diff = await readTurnDiffArtifacts({
          sessionId: owner.sessionId,
          turnId: operation.turnId,
          turns: seed.turns,
          artifactsDir,
          ownsRecord: record => record.parent === undefined,
          workspaceCwd: owner.cwd,
          turnHasMutationEvidence: mutationEvidenceInMessages(seed.messages, operation.turnId),
        });
      } catch (error) {
        if (error instanceof TurnDiffNotFoundError) throw new ProjectionError(410, 'RESYNC_REQUIRED', 'The turn is not part of the session branch');
        diff = failedTurnDiff(owner.sessionId, operation.turnId, error);
      }
      return { type: 'turn.diff', diff };
    }
  }
}
