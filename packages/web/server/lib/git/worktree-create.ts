import fs from 'fs';
import { rollbackCreatedBranch } from './service-contracts.js';
import type { BranchStart, WorktreeCandidate, WorktreeCreateInput, WorktreeCreateResult, WorktreeProjectContext, WorktreeServerOptions } from './service-contracts.js';
import { bootstrapFailureCode } from './worktree-bootstrap-status.js';
import { branchNameClashesWithExistingRef, prepareChangeRequestLocalBranch, prepareWorktreeCreateSource, readLocalBranchTip, resolveCheckoutRemoteName, resolveExistingWorktreeSource, resolveRemoteBranchRef, resumeFailedChangeRequestWorktree } from './worktree-source.js';
import { captureRemoteUrl, ensureRemoteWithUrl, ensureRemoteWithUrlUnlocked, isSameRemoteUrl, networkRemoteName, restoreProvisionedRemote, withRemoteProvisioningQueue } from './remote-provisioning-instance.js';
import { cleanBranchName } from './existing-branch-refs.js';
import { cleanupFailedFastWorktreeCreate, startWorktreeBootstrap } from './worktree-bootstrap-run.js';
import { contributorProvenanceResult } from './worktree-resume.js';
import { createWorktreeWithCommand } from './worktree-start-command.js';
import { errorField, gitMutationTimeoutMs, hasErrorFields, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { findBranchInUse, isBranchKeptOnWorktreeRemoval, normalizeStartRef, resolveCandidateDirectory } from './worktree-naming.js';
import { fingerprintRemoteUrl } from '../source-control/url-redaction.js';
import { isBootstrapPersistenceFailure, setWorktreeBootstrapState, trackWorktreeBootstrapTask, WORKTREE_BOOTSTRAP_FAILED, WORKTREE_BOOTSTRAP_PENDING, WORKTREE_BOOTSTRAP_PHASE_DIRECTORY_CREATED } from './worktree-bootstrap-state.js';
import { isFilenameTooLongError } from './worktree-populate.js';
import { localBranchNameOf, recordBranchParent } from './branch-base.js';
import { publishWorktreeTopologyChange } from './worktree-topology.js';
import { resolveWorktreeProjectContext } from './worktree-project.js';
import { validateWorktreeCreate } from './worktree-create-validation.js';
import { withGitRepositoryMutationQueue } from './repository-context.js';
import { worktreeBootstrapFailureMessage } from './worktree-bootstrap-storage.js';
import { worktreeRegistry } from './worktree-registry-server.js';

const fsp = fs.promises;

const assertWorktreeCreatePreflight = async (directory: string, input: WorktreeCreateInput = {}) => {
  const validation = await validateWorktreeCreate(directory, input);
  if (validation?.ok) {
    return;
  }

  const message = validation?.errors
    ?.map((error) => error?.message)
    .filter(Boolean)
    .join('\n') || 'Failed to validate worktree creation';
  const collision = validation?.errors?.find((error) => error?.code === 'remote_name_collision');
  if (collision) {
    throw Object.assign(new Error(collision.message), {
      code: 'CONTRIBUTOR_REMOTE_COLLISION',
      status: 409,
      remoteName: String(input?.ensureRemoteName || '').trim(),
    });
  }
  if (validation?.errors?.some((error) => error?.code === 'contributor_transfer_unavailable')) {
    throw Object.assign(new Error('Contributor worktree transfer requires managed credentials'), {
      code: 'CONTRIBUTOR_MANAGED_TRANSFER_REQUIRED', status: 409,
    });
  }
  throw new Error(message);
};

async function attachGitWorktreeToCandidateWithoutRemoteRollback(context: WorktreeProjectContext, candidate: WorktreeCandidate, input: WorktreeCreateInput = {}, serverOptions: WorktreeServerOptions = {}) {
  const mode = input?.mode === 'existing' ? 'existing' : 'new';

  const startRef = normalizeStartRef(input?.startRef);

  const ensureRemoteName = String(input?.ensureRemoteName || '').trim();

  const ensureRemoteUrl = String(input?.ensureRemoteUrl || '').trim();

  let localBranch = '';

  let inferredUpstream = null;

  let shouldSetUpstream = input?.contributorFork === true ? false : Boolean(input?.setUpstream);

  let checkoutRemoteName = '';

  const expectedRevision = String(input?.expectedRevision || '').trim();

  const contributorFork = input?.contributorFork === true;

  const contributorSource = serverOptions.contributorSource;

  if (contributorFork && (!ensureRemoteName || !ensureRemoteUrl || !expectedRevision
    || !contributorSource || !(serverOptions.contributorProvenance?.compareAndSwap instanceof Function))) {
    throw Object.assign(new Error('Contributor worktree provenance requirements are incomplete'), {
      code: 'INVALID_CONTRIBUTOR_WORKTREE', status: 400,
    });
  }

  let createdLocalBranch = false;

  let parsedStartBranch = null;

  let movedLocalBranch = null;

  const worktreeAddArgs = ['worktree', 'add', '--no-checkout'];

  const createCommand = contributorFork ? '' : String(input?.createCommand || '').trim();

  let branchStart: BranchStart | null = null;

  if (mode === 'existing') {
    const resolved = await resolveExistingWorktreeSource(context.primaryWorktree, input, 'create');
    localBranch = resolved.localBranch;
    shouldSetUpstream = resolved.setUpstream;

    const inUse = await findBranchInUse(context.primaryWorktree, localBranch);
    if (inUse) {
      throw new Error(`Branch is already checked out in ${inUse.worktree}`);
    }

    const reusedBranch = serverOptions.changeRequestLocalBranch;
    if (resolved.createLocalBranch && reusedBranch?.branch === localBranch) {
      if (await readLocalBranchTip(context.primaryWorktree, localBranch) !== reusedBranch.tip) {
        throw new Error(`Branch ${localBranch} changed during worktree creation`);
      }
      worktreeAddArgs.push('-B', localBranch);
      movedLocalBranch = reusedBranch;
    } else if (resolved.createLocalBranch) {
      worktreeAddArgs.push('-b', localBranch);
      createdLocalBranch = true;
    }
    const checkoutStart = expectedRevision && resolved.createLocalBranch
      ? expectedRevision
      : resolved.checkoutRef;
    worktreeAddArgs.push(candidate.directory, checkoutStart);
    if (resolved.createLocalBranch) branchStart = { start: checkoutStart, force: Boolean(movedLocalBranch) };
    if (resolved.upstream) {
      inferredUpstream = {
        remote: resolved.upstream.remote,
        branch: resolved.upstream.branch,
      };
    }
    if (resolved.createLocalBranch && resolved.upstream
      && (contributorFork || (ensureRemoteName && ensureRemoteUrl))) {
      checkoutRemoteName = resolved.upstream.remote;
    }
  } else {
    localBranch = candidate.branch;
    if (!localBranch) {
      throw new Error('Failed to resolve branch name for new worktree');
    }

    const branchExists = await runGitCommand(context.primaryWorktree, ['show-ref', '--verify', '--quiet', `refs/heads/${localBranch}`]);
    if (branchExists.success) {
      throw new Error(`Branch already exists: ${localBranch}`);
    }

    const inUse = await findBranchInUse(context.primaryWorktree, localBranch);
    if (inUse) {
      throw new Error(`Branch is already checked out in ${inUse.worktree}`);
    }

    worktreeAddArgs.push('-b', localBranch, candidate.directory);
    if (startRef && startRef !== 'HEAD') {
      worktreeAddArgs.push(startRef);
    }

    const parsedRemoteStartRef = await resolveRemoteBranchRef(context.primaryWorktree, startRef);
    if (parsedRemoteStartRef) {
      parsedStartBranch = parsedRemoteStartRef.branch;
      worktreeAddArgs.splice(2, 0, '--no-track');
      inferredUpstream = {
        remote: parsedRemoteStartRef.remote,
        branch: parsedRemoteStartRef.branch,
      };
      checkoutRemoteName = parsedRemoteStartRef.remote;
    }
    branchStart = { start: startRef && startRef !== 'HEAD' ? startRef : 'HEAD', noTrack: Boolean(parsedRemoteStartRef) };
  }

  if (mode === 'existing' && ensureRemoteName && ensureRemoteUrl) {
    await ensureRemoteWithUrlUnlocked(context.primaryWorktree, ensureRemoteName, ensureRemoteUrl);
  }

  if (!checkoutRemoteName) {
    checkoutRemoteName = await resolveCheckoutRemoteName(context.primaryWorktree, mode === 'existing' ? localBranch : startRef) ?? '';
  }
  checkoutRemoteName = await networkRemoteName(context.primaryWorktree, checkoutRemoteName);

  const branchNameConflict = (mode === 'new' || createdLocalBranch)
    && await branchNameClashesWithExistingRef(context.primaryWorktree, localBranch);

  const releaseLocalBranch = async () => {
    if (createdLocalBranch) return (await runGitCommand(context.primaryWorktree, ['branch', '-D', localBranch])).success;
    if (movedLocalBranch) {
      return (await runGitCommand(context.primaryWorktree, ['branch', '-f', `refs/heads/${localBranch}`, movedLocalBranch.tip])).success;
    }
    return true;
  };

  if (createCommand) {
    try {
      const directory = await createWorktreeWithCommand({
        primaryWorktree: context.primaryWorktree,
        directory: candidate.directory,
        branch: localBranch,
        branchStart,
        command: createCommand,
        withMutationQueue: withGitRepositoryMutationQueue,
      }).catch(async (error) => {
        if (error?.branchMade && !(await findBranchInUse(context.primaryWorktree, localBranch))) {
          await withGitRepositoryMutationQueue(context.primaryWorktree, async () => {
            if (mode === 'new') await runGitCommand(context.primaryWorktree, ['branch', '-D', localBranch]);
            else await releaseLocalBranch();
          });
        }
        throw error;
      });
      candidate = { ...candidate, directory };
      if (mode === 'new') {
        const parent = parsedStartBranch ?? await localBranchNameOf(context.primaryWorktree, startRef);
        await withGitRepositoryMutationQueue(context.primaryWorktree, async () => {
          await recordBranchParent(context.primaryWorktree, localBranch, parent);
        });
      }
    } catch (error) {
      if (branchNameConflict && !errorField(error, 'code')) {
        if (!hasErrorFields(error)) throw error;
        throw Object.assign(error, { code: 'BRANCH_NAME_CONFLICT' });
      }
      throw error;
    }
  } else {
    const runCreationMutation = () => withGitRepositoryMutationQueue(context.primaryWorktree, async () => {
      if (movedLocalBranch && contributorFork) {
        await runGitCommand(context.primaryWorktree, ['config', '--unset-all', `branch.${localBranch}.remote`]);
        await runGitCommand(context.primaryWorktree, ['config', '--unset-all', `branch.${localBranch}.merge`]);
      }
      await worktreeRegistry.add(context.primaryWorktree, worktreeAddArgs, candidate.directory, 'Failed to create git worktree', { timeoutMs: gitMutationTimeoutMs() });
      if (mode === 'new') {
        const parent = parsedStartBranch ?? await localBranchNameOf(context.primaryWorktree, startRef);
        await recordBranchParent(context.primaryWorktree, localBranch, parent);
      }
    });

    try {
      await runCreationMutation();
    } catch (error) {
      if (branchNameConflict && !errorField(error, 'code')) {
        if (!hasErrorFields(error)) throw error;
        throw Object.assign(error, { code: 'BRANCH_NAME_CONFLICT' });
      }
      throw error;
    }
  }

  await publishWorktreeTopologyChange(context.primaryWorktree);

  if (expectedRevision) {
    const createdHead = await runGitCommand(candidate.directory, ['rev-parse', '--verify', 'HEAD']);
    if (!createdHead.success || String(createdHead.stdout || '').trim() !== expectedRevision) {
      const removed = await withGitRepositoryMutationQueue(context.primaryWorktree, async () => {
        const removal = await runGitCommand(context.primaryWorktree, ['worktree', 'remove', '--force', candidate.directory]);
        return { removal, released: removal.success ? await releaseLocalBranch() : true };
      });
      if (removed.removal.success && !removed.released) {
        throw new Error('Created worktree revision does not match the requested change request head, and the local branch could not be restored safely');
      }
      if (!removed.removal.success) {
        throw new Error('Created worktree revision does not match the requested change request head, and the worktree could not be removed safely');
      }
      throw new Error('Created worktree revision does not match the requested change request head');
    }
  }

  let provenanceRecord = null;

  if (contributorFork && contributorSource && serverOptions.contributorProvenance) {
    try {
      provenanceRecord = await serverOptions.contributorProvenance.compareAndSwap(candidate.directory, 0, {
        kind: 'contributor-fork',
        remoteName: ensureRemoteName,
        endpointFingerprint: fingerprintRemoteUrl(ensureRemoteUrl),
        sourceSha: expectedRevision.toLowerCase(),
        sourceRef: contributorSource.headRef,
        sourceProjectId: contributorSource.sourceProject.id,
        targetProjectId: contributorSource.targetProject.id,
        provider: contributorSource.context.provider,
        instance: contributorSource.context.instance,
        accountId: contributorSource.context.accountId,
        bindingRevision: contributorSource.context.bindingRevision,
        primaryRemote: contributorSource.context.primaryRemote,
        projectId: context.projectID,
        setupCommand: String(input?.startCommand || '').trim(),
      });
    } catch (error) {
      await withGitRepositoryMutationQueue(context.primaryWorktree, async () => {
        const removal = await runGitCommand(context.primaryWorktree, ['worktree', 'remove', '--force', candidate.directory]);
        if (removal.success) await releaseLocalBranch();
      });
      throw error;
    }
  }

  const upstreamRemote = shouldSetUpstream
    ? String(input?.upstreamRemote || inferredUpstream?.remote || '').trim()
    : '';

  const upstreamBranch = shouldSetUpstream
    ? String(input?.upstreamBranch || inferredUpstream?.branch || '').trim()
    : '';

  const headResult = await runGitCommand(candidate.directory, ['rev-parse', 'HEAD']);
  const head = String(headResult.stdout || '').trim();
  const bootstrapStatus = await startWorktreeBootstrap({
    directory: candidate.directory,
    projectDirectory: context.requestedDirectory,
    primaryWorktree: context.primaryWorktree,
    localBranch,
    setUpstream: shouldSetUpstream,
    upstreamRemote,
    upstreamBranch,
    ensureRemoteName,
    ensureRemoteUrl,
    startCommand: input?.startCommand,
    contributorFork,
    hydrateCheckout: serverOptions.hydrateCheckout,
    checkoutRemoteName,
    bootstrapStore: serverOptions.bootstrapStore,
    populated: Boolean(createCommand),
    disposeInstance: serverOptions.disposeInstance,
  });

  const result: WorktreeCreateResult = {
    head,
    name: candidate.name,
    branch: localBranch,
    path: candidate.directory,
    directoryCreated: true,
    bootstrapStatus,
  };

  if ((mode === 'new' || createdLocalBranch) && headResult.success && head) {
    result[rollbackCreatedBranch] = () => withGitRepositoryMutationQueue(context.primaryWorktree, async () => {
      if (await isBranchKeptOnWorktreeRemoval(context.primaryWorktree, localBranch)) return;
      if (await readLocalBranchTip(context.primaryWorktree, localBranch) !== head) return;
      await runGitCommandOrThrow(context.primaryWorktree, ['branch', '-D', '--', localBranch], `Failed to delete local branch ${localBranch}`);
    });
  }
  if (provenanceRecord) result.provenance = contributorProvenanceResult(provenanceRecord.revision);

  return result;
}

export type WorktreeCreateOutput = Awaited<ReturnType<typeof createWorktree>>;

async function attachGitWorktreeToCandidate(context: WorktreeProjectContext, candidate: WorktreeCandidate, input: WorktreeCreateInput = {}, serverOptions: WorktreeServerOptions = {}) {
  const remoteName = String(input?.ensureRemoteName || '').trim();
  const remoteUrl = String(input?.ensureRemoteUrl || '').trim();
  if (!remoteName || !remoteUrl) {
    return attachGitWorktreeToCandidateWithoutRemoteRollback(context, candidate, input, serverOptions);
  }
  return withRemoteProvisioningQueue(context.primaryWorktree, remoteName, async () => {
    const previous = await captureRemoteUrl(context.primaryWorktree, remoteName);
    try {
      return await attachGitWorktreeToCandidateWithoutRemoteRollback(context, candidate, input, serverOptions);
    } catch (error) {
      if (previous.exists && !(await isSameRemoteUrl(context.primaryWorktree, previous.url, remoteUrl))) throw error;
      try {
        await restoreProvisionedRemote(context.primaryWorktree, remoteName, remoteUrl, previous);
      } catch (rollbackError) {
        const detail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
        throw new Error(`${error instanceof Error ? error.message : String(error)}, and the provisioned remote could not be restored: ${detail}`);
      }
      throw error;
    }
  });
}

export async function createWorktree(directory: string, input: WorktreeCreateInput = {}, serverOptions: WorktreeServerOptions = {}) {
  const mode = input?.mode === 'existing' ? 'existing' : 'new';
  const context = await resolveWorktreeProjectContext(directory);
  const resumed = await resumeFailedChangeRequestWorktree(context, input, serverOptions);
  if (resumed) return resumed;

  if (input?.returnAfterDirectoryCreated === true || input?.contributorFork === true) {
    await assertWorktreeCreatePreflight(directory, input);
  }

  const ensureRemoteName = String(input?.ensureRemoteName || '').trim();
  const ensureRemoteUrl = String(input?.ensureRemoteUrl || '').trim();
  if (mode !== 'existing' && ensureRemoteName && ensureRemoteUrl) {
    await ensureRemoteWithUrl(context.primaryWorktree, ensureRemoteName, ensureRemoteUrl);
  }
  const prepared = await prepareWorktreeCreateSource(context, input);
  const preparedInput = prepared.input;
  const changeRequestLocalBranch = mode === 'existing'
    ? await prepareChangeRequestLocalBranch(context.primaryWorktree, preparedInput)
    : null;
  const attachOptions = changeRequestLocalBranch ? { ...serverOptions, changeRequestLocalBranch } : serverOptions;
  const withBranchBackup = (result: WorktreeCreateResult) => (changeRequestLocalBranch?.backupBranch
    ? { ...result, branchBackup: changeRequestLocalBranch.backupBranch }
    : result);

  await fsp.mkdir(context.worktreeRoot, { recursive: true });
  context.worktreeRoot = await fsp.realpath(context.worktreeRoot);

  const preferredName = String(preparedInput?.worktreeName || preparedInput?.name || '').trim();
  const preferredBranchName = cleanBranchName(String(preparedInput?.branchName || '').trim());

  const candidate = await resolveCandidateDirectory(
    context.worktreeRoot,
    preferredName,
    mode === 'new' && preferredBranchName ? preferredBranchName : '',
    context.primaryWorktree
  );

  const usesCreateCommand = preparedInput?.contributorFork !== true && Boolean(String(preparedInput?.createCommand || '').trim());
  if (preparedInput?.returnAfterDirectoryCreated === true && preparedInput?.contributorFork !== true && !usesCreateCommand) {
    await fsp.mkdir(candidate.directory, { recursive: false });

    let bootstrapStatus;
    try {
      bootstrapStatus = await setWorktreeBootstrapState(
        candidate.directory,
        WORKTREE_BOOTSTRAP_PENDING,
        WORKTREE_BOOTSTRAP_PHASE_DIRECTORY_CREATED,
        null,
        undefined,
        undefined,
        serverOptions.bootstrapStore,
      );
    } catch (error) {
      if (!isBootstrapPersistenceFailure(error)) throw error;
      bootstrapStatus = error.bootstrapStatus;
    }
    const localBranch = mode === 'existing'
      ? cleanBranchName(String(preparedInput?.branchName || preparedInput?.existingBranch || candidate.branch || '').trim())
      : candidate.branch;

    if (bootstrapStatus === null) throw new TypeError('Missing worktree bootstrap state');
    const task = bootstrapStatus.status === WORKTREE_BOOTSTRAP_PENDING
      ? attachGitWorktreeToCandidate(context, candidate, preparedInput, attachOptions).catch(async (error) => {
        const failureCode = bootstrapFailureCode(
          error,
          isFilenameTooLongError(error instanceof Error ? error.message : error),
        );
        await setWorktreeBootstrapState(
          candidate.directory,
          WORKTREE_BOOTSTRAP_FAILED,
          WORKTREE_BOOTSTRAP_PHASE_DIRECTORY_CREATED,
          worktreeBootstrapFailureMessage(failureCode)
          ?? 'Worktree creation failed. Inspect the checkout and repair it before use.',
          undefined,
          failureCode,
          serverOptions.bootstrapStore,
        ).catch(() => { });
        await cleanupFailedFastWorktreeCreate(context, candidate, serverOptions.bootstrapStore);
        console.warn('Background worktree creation failed:', error instanceof Error ? error.message : String(error));
      })
      : null;
    if (task) trackWorktreeBootstrapTask(candidate.directory, task);

    const result: WorktreeCreateResult = {
      head: '',
      name: candidate.name,
      branch: localBranch,
      path: candidate.directory,
      directoryCreated: true,
      bootstrapStatus,
    };
    if (prepared.sourceFetchFailed) {
      result.sourceFetchFailed = true;
      if (prepared.sourceFetchReason) result.sourceFetchReason = prepared.sourceFetchReason;
    }
    return withBranchBackup(result);
  }

  const result = withBranchBackup(await attachGitWorktreeToCandidate(context, candidate, preparedInput, attachOptions));
  if (!prepared.sourceFetchFailed) return result;
  return prepared.sourceFetchReason
    ? { ...result, sourceFetchFailed: true, sourceFetchReason: prepared.sourceFetchReason }
    : { ...result, sourceFetchFailed: true };
}