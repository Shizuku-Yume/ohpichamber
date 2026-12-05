import type {
  GitAPI,
  GitBranch,
  GitNetworkOperation,
  GitStatus,
  SourceControlAPI,
  SourceControlBindingRead,
} from '@/lib/api/types';
import { effectiveRepositoryBinding } from '@/lib/source-control/types';
import { getRuntimeKey } from '@/lib/runtime-switch';
import {
  BoundGitNetworkOperationError,
  buildBoundBranchPushRequest,
  buildBoundGitNetworkOperationRequest,
  executePlan,
  interpretGitNetworkTerminalOperation,
  planOperation,
  requireCurrentRuntime,
  announcePush,
  type BoundGitNetworkDependencies,
  type GitPublishTargets,
} from '@/lib/boundGitNetworkOperation';

export type GitPublishContext = {
  action: 'push' | 'sync';
  directory: string;
  runtime: string;
  bindingRead: SourceControlBindingRead;
  status: GitStatus;
  branches: GitBranch;
};

export type GitPublishSelection = GitPublishContext & { targets: GitPublishTargets };

export const readGitPublishContext = async ({
  action, directory, git, sourceControl, runtimeKey = getRuntimeKey,
}: {
  action: 'push' | 'sync';
  directory: string;
  git: Pick<GitAPI, 'getGitStatus' | 'getGitBranches'>;
  sourceControl: Pick<SourceControlAPI, 'repositoryBinding'>;
  runtimeKey?: () => string;
}): Promise<GitPublishContext> => {
  const runtime = runtimeKey();
  const [bindingRead, status, branches] = await Promise.all([
    sourceControl.repositoryBinding(directory), git.getGitStatus(directory), git.getGitBranches(directory, { remote: 'local' }),
  ]);
  requireCurrentRuntime(runtimeKey, runtime);
  const remotes = effectiveRepositoryBinding(bindingRead).remotes;
  if (remotes.length === 0) throw new BoundGitNetworkOperationError('binding-required');
  if (!remotes.some((remote) => remote.readiness === 'ready')) {
    throw new BoundGitNetworkOperationError('binding-needs-attention');
  }
  if (!remotes.some((remote) => remote.readiness === 'ready' && remote.mode !== 'anonymous')) throw new BoundGitNetworkOperationError('anonymous-read-only');
  if (!status.current || status.current === 'HEAD') throw new BoundGitNetworkOperationError('branch-required');
  if (status.current !== branches.current) throw new BoundGitNetworkOperationError('publish-selection-stale');
  return { action, directory, runtime, bindingRead, status, branches };
};

export const validateGitPublishSelection = async ({
  selection, git, sourceControl, runtimeKey = getRuntimeKey, allowNewCommit = false,
}: {
  selection: GitPublishSelection;
  git: Pick<GitAPI, 'getGitStatus' | 'getGitBranches'>;
  sourceControl: Pick<SourceControlAPI, 'repositoryBinding'>;
  runtimeKey?: () => string;
  allowNewCommit?: boolean;
}): Promise<GitPublishContext> => {
  requireCurrentRuntime(runtimeKey, selection.runtime);
  const current = await readGitPublishContext({ ...selection, git, sourceControl, runtimeKey });
  const previousBinding = effectiveRepositoryBinding(selection.bindingRead);
  const binding = effectiveRepositoryBinding(current.bindingRead);
  if (current.status.current !== selection.status.current
    || current.status.tracking !== selection.status.tracking
    || binding.repositoryId !== previousBinding.repositoryId
    || binding.revision !== previousBinding.revision
    || binding.configRevision !== previousBinding.configRevision
    || JSON.stringify(binding.remotes) !== JSON.stringify(previousBinding.remotes)
    || (!allowNewCommit && current.status.current !== null && selection.status.current !== null
      && current.branches.branches[current.status.current]?.commit
        !== selection.branches.branches[selection.status.current]?.commit)) {
    throw new BoundGitNetworkOperationError('publish-selection-stale');
  }
  return current;
};

export const prepareGitPublish = async ({
  choose, ...dependencies
}: Parameters<typeof readGitPublishContext>[0] & {
  choose: (context: GitPublishContext) => Promise<GitPublishTargets | null>;
}): Promise<GitPublishSelection> => {
  const context = await readGitPublishContext(dependencies);
  const targets = await choose(context);
  requireCurrentRuntime(dependencies.runtimeKey ?? getRuntimeKey, context.runtime);
  if (!targets) throw new BoundGitNetworkOperationError('publish-cancelled');
  const selection = { ...context, targets };
  await validateGitPublishSelection({ ...dependencies, selection });
  if (context.action === 'sync') {
    buildBoundGitNetworkOperationRequest({ ...context, action: 'sync', remoteName: '', targets });
  } else {
    buildBoundBranchPushRequest({
      ...context, branch: context.status.current ?? '', remoteName: targets.push.remoteName, destinationRef: targets.push.ref,
    });
  }
  return selection;
};

export const runPreparedGitPublish = async ({
  selection, git, sourceControl, runtimeKey = getRuntimeKey, allowNewCommit = false, assertCurrent, onOperation,
}: BoundGitNetworkDependencies & {
  selection: GitPublishSelection;
  git: Pick<GitAPI, 'getGitStatus' | 'getGitBranches' | 'planNetworkOperation' | 'executeNetworkOperation' | 'getNetworkOperation'>;
  allowNewCommit?: boolean;
  assertCurrent?: () => void;
}): Promise<GitNetworkOperation> => {
  const current = await validateGitPublishSelection({ selection, git, sourceControl, runtimeKey, allowNewCommit });
  assertCurrent?.();
  const request = selection.action === 'sync'
    ? buildBoundGitNetworkOperationRequest({ ...current, action: 'sync', remoteName: '', targets: selection.targets })
    : buildBoundBranchPushRequest({
      ...current, branch: current.status.current ?? '', remoteName: selection.targets.push.remoteName,
      destinationRef: selection.targets.push.ref, configureUpstream: !current.status.tracking,
    });
  const plan = await planOperation(git, request, runtimeKey, selection.runtime, onOperation);
  requireCurrentRuntime(runtimeKey, selection.runtime);
  assertCurrent?.();
  const completion = await executePlan(git, plan, runtimeKey, selection.runtime, onOperation);
  if (completion.target.operation !== selection.action) throw new BoundGitNetworkOperationError('invalid-terminal-state');
  if (selection.action === 'sync') interpretGitNetworkTerminalOperation(completion, 'sync');
  announcePush(selection.directory, selection.runtime);
  return completion;
};
