import { fetchRemoteBranchRef } from './diff-range.js';
import { cleanBranchName, parseRemoteBranchRef } from './existing-branch-refs.js';
import { errorField, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { canonicalPath } from './mutation-queue.js';
import { ensureRemoteWithUrlUnlocked, remoteProvisioning } from './remote-provisioning-instance.js';
import { getStatus } from './status.js';
import { hasActiveWorktreeBootstrap, WORKTREE_BOOTSTRAP_FAILED } from './worktree-bootstrap-state.js';
import { getWorktreeBootstrapStatus } from './worktree-bootstrap-status.js';
import { findBranchInUse, normalizeStartRef, resolveBranchForExistingMode } from './worktree-naming.js';
import { createWorktreeResume } from './worktree-resume.js';
import { normalizeGitOutputPath } from './output-path.js';
import { startWorktreeBootstrap } from './worktree-bootstrap-run.js';
import { checkPathExists } from './worktree-project.js';
import type { BootstrapStore, WorktreeCreateInput, WorktreeProjectContext } from './service-contracts.js';

export const resolveRemoteBranchRef = async (primaryWorktree: string, value: string) => {
  const raw = String(value || '').trim();
  const parsed = parseRemoteBranchRef(raw);
  if (!parsed) {
    return null;
  }

  if (raw.startsWith('refs/remotes/') || raw.startsWith('remotes/')) {
    return parsed;
  }
  if (raw.startsWith('refs/')) {
    return null;
  }

  const localRef = `refs/heads/${raw}`;
  const localExists = await runGitCommand(primaryWorktree, ['show-ref', '--verify', '--quiet', localRef]);
  if (localExists.success) {
    return null;
  }

  return parsed;
};

export const resolveCheckoutRemoteName = async (primaryWorktree: string, startRef: string) => {
  const raw = String(startRef || '').trim();
  const branch = raw && raw !== 'HEAD'
    ? raw.replace(/^refs\/heads\//, '')
    : (await runGitCommand(primaryWorktree, ['symbolic-ref', '--short', '-q', 'HEAD'])).stdout.trim();
  if (branch) {
    const upstream = await runGitCommand(primaryWorktree, ['config', '--get', `branch.${branch}.remote`]);
    const name = upstream.success ? upstream.stdout.trim() : '';
    if (name) return name;
  }
  const remotes = await runGitCommand(primaryWorktree, ['remote']);
  const names = remotes.success ? remotes.stdout.split('\n').map((line) => line.trim()).filter(Boolean) : [];
  if (names.length === 1) return names[0];
  return names.includes('origin') ? 'origin' : '';
};

export const resolveExistingWorktreeSource = async (primaryWorktree: string, input: WorktreeCreateInput = {}, intent = 'create') => {
  const preferredBranchName = cleanBranchName(String(input?.branchName || '').trim());
  const ensureRemoteName = String(input?.ensureRemoteName || '').trim();
  const ensureRemoteUrl = String(input?.ensureRemoteUrl || '').trim();
  const requestedExistingBranch = String(input?.existingBranch || '').trim();
  const wantUpstream = Boolean(input?.setUpstream);
  const explicitUpstreamRemote = String(input?.upstreamRemote || '').trim();
  const explicitUpstreamBranch = String(input?.upstreamBranch || '').trim();
  const expectedRevision = String(input?.expectedRevision || '').trim();
  const contributorTransferComplete = input?.contributorFork === true
    && input?.contributorTransferComplete === true;
  const parsedExistingRemote = await resolveRemoteBranchRef(primaryWorktree, requestedExistingBranch);

  if (
    parsedExistingRemote
    && ensureRemoteName
    && ensureRemoteUrl
    && parsedExistingRemote.remote === ensureRemoteName
  ) {
    if (contributorTransferComplete) {
      if (intent === 'create') {
        await ensureRemoteWithUrlUnlocked(primaryWorktree, ensureRemoteName, ensureRemoteUrl);
      }
      const transferredRevision = await runGitCommand(
        primaryWorktree,
        ['rev-parse', '--verify', parsedExistingRemote.remoteRef]
      );
      if (!transferredRevision.success
        || (expectedRevision && String(transferredRevision.stdout || '').trim() !== expectedRevision)) {
        throw new Error('Transferred branch revision does not match the requested change request head');
      }
    } else {
      if (intent === 'create') {
        await ensureRemoteWithUrlUnlocked(primaryWorktree, ensureRemoteName, ensureRemoteUrl);
      }
      const localRevision = await runGitCommand(
        primaryWorktree,
        ['rev-parse', '--verify', parsedExistingRemote.remoteRef]
      );
      if (!localRevision.success) {
        throw new Error(`Remote branch is not available locally: ${parsedExistingRemote.remoteRef}. Transfer it explicitly and retry.`);
      }
      if (expectedRevision && String(localRevision.stdout || '').trim() !== expectedRevision) {
        throw new Error('Remote branch revision does not match the requested change request head');
      }
    }

    const localBranch = cleanBranchName(preferredBranchName || parsedExistingRemote.branch);
    return {
      localBranch,
      checkoutRef: parsedExistingRemote.remoteRef,
      createLocalBranch: true,
      setUpstream: wantUpstream,
      upstream: {
        remote: explicitUpstreamRemote || parsedExistingRemote.remote,
        branch: explicitUpstreamBranch || parsedExistingRemote.branch,
      },
    };
  }

  if (!requestedExistingBranch) {
    throw new Error('existingBranch is required in existing mode');
  }

  const resolved = await resolveBranchForExistingMode(
    primaryWorktree,
    requestedExistingBranch,
    preferredBranchName
  );
  if (expectedRevision) {
    const resolvedRevision = await runGitCommand(primaryWorktree, ['rev-parse', '--verify', resolved.checkoutRef]);
    if (!resolvedRevision.success || String(resolvedRevision.stdout || '').trim() !== expectedRevision) {
      throw new Error('Existing branch revision does not match the requested change request head');
    }
  }
  const upstream = resolved.remoteRef
    ? {
      remote: explicitUpstreamRemote || resolved.remoteRef.remote,
      branch: explicitUpstreamBranch || resolved.remoteRef.branch,
    }
    : (explicitUpstreamRemote && explicitUpstreamBranch
      ? { remote: explicitUpstreamRemote, branch: explicitUpstreamBranch }
      : null);

  return {
    localBranch: resolved.localBranch,
    checkoutRef: resolved.checkoutRef,
    createLocalBranch: resolved.createLocalBranch,
    setUpstream: wantUpstream && Boolean(upstream),
    upstream,
  };
};

export const ensureLocalRemoteBranchRef = async (primaryWorktree: string, remoteName: string, branchName: string) => {
  const localCheck = await checkLocalRemoteBranchExists(primaryWorktree, remoteName, branchName);
  if (localCheck.found || !localCheck.success) return localCheck;
  await fetchRemoteBranchRef(primaryWorktree, remoteName, branchName).catch(() => undefined);
  return checkLocalRemoteBranchExists(primaryWorktree, remoteName, branchName);
};

export const checkLocalRemoteBranchExists = async (primaryWorktree: string, remoteName: string, branchName: string) => {
  const remote = String(remoteName || '').trim();
  const branch = String(branchName || '').trim();
  if (!remote || !branch) {
    return { success: false, found: false };
  }

  const localRef = await runGitCommand(
    primaryWorktree,
    ['show-ref', '--verify', '--quiet', `refs/remotes/${remote}/${branch}`]
  );
  return {
    success: true,
    found: localRef.success,
  };
};

export const readLocalBranchTip = async (primaryWorktree: string, branch: string) => {
  const result = await runGitCommand(primaryWorktree, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  return result.success ? String(result.stdout || '').trim() : '';
};

export const prepareChangeRequestLocalBranch = async (primaryWorktree: string, input: WorktreeCreateInput = {}) => {
  const expectedRevision = String(input?.expectedRevision || '').trim();
  if (input?.changeRequestTransfer !== true || !expectedRevision) return null;
  const remoteRef = await resolveRemoteBranchRef(primaryWorktree, String(input?.existingBranch || '').trim());
  const branch = cleanBranchName(String(input?.branchName || '').trim() || remoteRef?.branch || '');
  if (!remoteRef || !branch) return null;
  const tip = await readLocalBranchTip(primaryWorktree, branch);
  if (!tip || await findBranchInUse(primaryWorktree, branch)) return null;
  if (await isAncestorRef(primaryWorktree, tip, expectedRevision)) return { branch, tip, backupBranch: null };

  const backupBranch = `${branch}-backup-${tip.slice(0, 7)}`;
  const backupTip = await readLocalBranchTip(primaryWorktree, backupBranch);
  if (backupTip && backupTip !== tip) {
    throw new Error(`Branch ${branch} has commits the change request no longer has, and ${backupBranch} already exists`);
  }
  if (!backupTip) {
    await runGitCommandOrThrow(primaryWorktree, ['branch', '--no-track', backupBranch, tip], `Failed to keep ${branch} as ${backupBranch}`);
  }
  return { branch, tip, backupBranch };
};

export const branchNameClashesWithExistingRef = async (primaryWorktree: string, branchName: string) => {
  const segments = String(branchName || '').split('/').filter(Boolean);
  if (segments.length === 0) return false;
  const candidates = segments.map((_, index) => `refs/heads/${segments.slice(0, index + 1).join('/')}`);
  const target = candidates[candidates.length - 1];
  const result = await runGitCommand(primaryWorktree, ['for-each-ref', '--format=%(refname)', ...candidates]);
  if (!result.success) return false;
  return String(result.stdout || '').split(/\r?\n/).map((line) => line.trim()).some((ref) => (
    candidates.includes(ref) || ref.startsWith(`${target}/`)
  ));
};

export const readFailedWorktreeSetup = async (primaryWorktree: string, directory: string, bootstrapStore?: BootstrapStore) => {
  if (await canonicalPath(directory) === await canonicalPath(primaryWorktree)) return null;
  if (await hasActiveWorktreeBootstrap(directory)) return null;
  const state = await getWorktreeBootstrapStatus(directory, { bootstrapStore });
  return state.status === WORKTREE_BOOTSTRAP_FAILED ? state : null;
};

export const { resumeFailedChangeRequestWorktree } = createWorktreeResume({
  ...remoteProvisioning, runGitCommand, runGitCommandOrThrow, findBranchInUse, readFailedWorktreeSetup,
  startWorktreeBootstrap, normalizeGitOutputPath, checkPathExists,
});


const isAncestorRef = async (cwd: string, ancestor: string, descendant: string) => {
  const result = await runGitCommand(cwd, ['merge-base', '--is-ancestor', ancestor, descendant]);
  return result.success;
};

export const resolvePublishedLocalBranchUpstream = async (primaryWorktree: string, startRef: string) => {
  const branch = String(startRef || '').trim().replace(/^refs\/heads\//, '');
  if (!branch || branch === 'HEAD') return null;
  const localRef = `refs/heads/${branch}`;
  const refs = await runGitCommand(primaryWorktree, [
    'for-each-ref',
    '--format=%(refname)%00%(upstream)%00%(upstream:remotename)%00%(upstream:remoteref)',
    localRef,
  ]);
  if (!refs.success) return null;
  const line = refs.stdout.split('\n').find((entry) => entry.startsWith(`${localRef}\0`));
  if (!line) return null;
  const [, trackingRef, remote, remoteRef] = line.split('\0');
  const remoteBranch = String(remoteRef || '').replace(/^refs\/heads\//, '');
  if (!remote || !remoteBranch || trackingRef !== `refs/remotes/${remote}/${remoteBranch}`) return null;
  if (!(await isAncestorRef(primaryWorktree, localRef, trackingRef))) return null;
  return { remote, branch: remoteBranch, localRef, trackingRef };
};

const sourceFetchFailure = <Failure>(error: Failure): { sourceFetchFailed: true; sourceFetchReason?: 'access' } => {
  const message = error instanceof Error ? error.message : String(error ?? '');
  const access = errorField(error, 'reason') === 'needs-attention' || errorField(error, 'code') === 'AUTHENTICATION_REQUIRED'
    || /authentication failed|could not read username|permission denied/i.test(message);
  return access ? { sourceFetchFailed: true, sourceFetchReason: 'access' } : { sourceFetchFailed: true };
};

export const preparePublishedLocalBranchSource = async (context: WorktreeProjectContext, input: WorktreeCreateInput, startRef: string): Promise<{ input: WorktreeCreateInput; sourceFetchFailed: boolean; sourceFetchReason?: 'access' }> => {
  const upstream = await resolvePublishedLocalBranchUpstream(context.primaryWorktree, startRef);
  if (!upstream) return { input, sourceFetchFailed: false };
  try {
    await fetchRemoteBranchRef(context.primaryWorktree, upstream.remote, upstream.branch);
  } catch (error) {
    return { input, ...sourceFetchFailure(error) };
  }
  if (!(await isAncestorRef(context.primaryWorktree, upstream.localRef, upstream.trackingRef))) {
    return { input, sourceFetchFailed: false };
  }
  return {
    input: { ...input, startRef: `remotes/${upstream.remote}/${upstream.branch}` },
    sourceFetchFailed: false,
  };
};

export const prepareWorktreeCreateSource = async (context: WorktreeProjectContext, input: WorktreeCreateInput = {}): Promise<{ input: WorktreeCreateInput; sourceFetchFailed: boolean; sourceFetchReason?: 'access' }> => {
  if (input?.mode === 'existing') {
    return { input, sourceFetchFailed: false };
  }

  const startRef = normalizeStartRef(input?.startRef);
  const remoteStartRef = await resolveRemoteBranchRef(context.primaryWorktree, startRef);
  if (!remoteStartRef) {
    return preparePublishedLocalBranchSource(context, input, startRef);
  }

  const status = await getStatus(context.primaryWorktree, { mode: 'light' }).catch(() => null);
  const trackingRef = status?.tracking
    ? await resolveRemoteBranchRef(context.primaryWorktree, status.tracking)
    : null;
  const canFallbackToLocal = Boolean(
    status?.current
    && status.ahead === 0
    && trackingRef?.fullRef === remoteStartRef.fullRef
  );

  try {
    await fetchRemoteBranchRef(context.primaryWorktree, remoteStartRef.remote, remoteStartRef.branch);
    return { input, sourceFetchFailed: false };
  } catch (error) {
    if (canFallbackToLocal) {
      return {
        input: { ...input, startRef: status?.current ?? null },
        ...sourceFetchFailure(error),
      };
    }

    const refExists = await runGitCommand(
      context.primaryWorktree,
      ['show-ref', '--verify', '--quiet', remoteStartRef.fullRef]
    );
    if (!refExists.success) {
      throw error;
    }
    console.warn(`Worktree create: failed to refresh ${remoteStartRef.remote}/${remoteStartRef.branch}, proceeding with the existing remote-tracking ref`);
    return { input, sourceFetchFailed: false };
  }
};