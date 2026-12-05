import fs from 'fs';
import type { BootstrapOptions, WorktreeCreateInput } from './service-contracts.js';
import { captureRemoteUrl, isSameRemoteUrl } from './remote-provisioning-instance.js';
import { checkLocalRemoteBranchExists, ensureLocalRemoteBranchRef, readFailedWorktreeSetup, resolveExistingWorktreeSource, resolveRemoteBranchRef } from './worktree-source.js';
import { cleanBranchName } from './existing-branch-refs.js';
import { findBranchInUse, normalizeStartRef, resolveCandidateDirectory } from './worktree-naming.js';
import { redactGitText } from './redaction.js';
import { resolveWorktreeProjectContext } from './worktree-project.js';
import { runGitCommand } from './git-exec.js';

const fsp = fs.promises;

export async function validateWorktreeCreate(directory: string, input: WorktreeCreateInput = {}, { bootstrapStore }: BootstrapOptions = {}) {
  const mode = input?.mode === 'existing' ? 'existing' : 'new';

  const errors: Array<{ code: string; message: string; setupFailed?: true }> = [];

  try {
    const context = await resolveWorktreeProjectContext(directory);
    const preferredBranchName = cleanBranchName(String(input?.branchName || '').trim());
    const startRef = normalizeStartRef(input?.startRef);
    const ensureRemoteName = String(input?.ensureRemoteName || '').trim();
    const ensureRemoteUrl = String(input?.ensureRemoteUrl || '').trim();
    const contributorFork = input?.contributorFork === true;
    const _requestedExistingBranch = String(input?.existingBranch || '').trim();
    let remoteCollision = false;
    if (contributorFork && ensureRemoteName && ensureRemoteUrl) {
      const existingRemote = await captureRemoteUrl(context.primaryWorktree, ensureRemoteName);
      remoteCollision = existingRemote.exists
        && !(await isSameRemoteUrl(context.primaryWorktree, existingRemote.url, ensureRemoteUrl));
      if (remoteCollision) {
        errors.push({
          code: 'remote_name_collision',
          message: `Remote ${ensureRemoteName} already exists with a different endpoint`,
        });
      }
    }
    const contributorNeedsTransfer = (contributorFork || input?.changeRequestTransfer === true)
      && input?.contributorTransferComplete !== true;

    let localBranch = '';
    let inferredUpstream = null;

    if (mode === 'existing') {
      if (contributorNeedsTransfer) {
        errors.push({
          code: 'contributor_transfer_unavailable',
          message: 'Contributor worktree transfer requires managed credentials',
        });
      } else if (!remoteCollision) {
        try {
          const resolved = await resolveExistingWorktreeSource(context.primaryWorktree, input, 'validate');
          localBranch = resolved.localBranch || '';
          if (resolved.upstream) {
            inferredUpstream = {
              remote: resolved.upstream.remote,
              branch: resolved.upstream.branch,
            };
          }
        } catch (error) {
          errors.push({ code: 'branch_not_found', message: error instanceof Error ? redactGitText(error.message) : 'Existing branch not found' });
        }
      }
    } else if (contributorFork) {
      errors.push({
        code: 'contributor_transfer_unavailable',
        message: 'Contributor worktree transfer requires managed credentials',
      });
    } else {
      if (preferredBranchName) {
        const exists = await runGitCommand(context.primaryWorktree, ['show-ref', '--verify', '--quiet', `refs/heads/${preferredBranchName}`]);
        if (exists.success) {
          errors.push({
            code: 'branch_exists',
            message: `Branch already exists: ${preferredBranchName}`,
          });
        }
        localBranch = preferredBranchName;
      }

      const parsedRemoteRef = await resolveRemoteBranchRef(context.primaryWorktree, startRef);
      if (startRef && startRef !== 'HEAD') {
        if (parsedRemoteRef && ensureRemoteName && ensureRemoteUrl && ensureRemoteName === parsedRemoteRef.remote) {
          const remoteCheck = await checkLocalRemoteBranchExists(
            context.primaryWorktree,
            parsedRemoteRef.remote,
            parsedRemoteRef.branch
          );
          if (!remoteCheck.found) {
            errors.push({
              code: 'start_ref_not_found',
              message: `Remote branch is not available locally: ${parsedRemoteRef.remoteRef}`,
            });
          }
        } else if (parsedRemoteRef) {
          const remoteCheck = await ensureLocalRemoteBranchRef(
            context.primaryWorktree,
            parsedRemoteRef.remote,
            parsedRemoteRef.branch
          );
          if (!remoteCheck.found) {
            errors.push({
              code: 'start_ref_not_found',
              message: `Remote branch not found: ${parsedRemoteRef.remoteRef}`,
            });
          }
        } else {
          const startRefExists = await runGitCommand(context.primaryWorktree, ['rev-parse', '--verify', '--quiet', startRef]);
          if (!startRefExists.success) {
            errors.push({
              code: 'start_ref_not_found',
              message: `Start ref not found: ${startRef}`,
            });
          }
        }
      }

      if (parsedRemoteRef) {
        inferredUpstream = {
          remote: parsedRemoteRef.remote,
          branch: parsedRemoteRef.branch,
        };
      }
    }

    if (localBranch) {
      const inUse = await findBranchInUse(context.primaryWorktree, localBranch);
      if (inUse) {
        const branchInUse: (typeof errors)[number] = {
          code: 'branch_in_use',
          message: `Branch is already checked out in ${inUse.worktree}`,
        };
        if (inUse.worktree && await readFailedWorktreeSetup(context.primaryWorktree, inUse.worktree, bootstrapStore)) {
          branchInUse.setupFailed = true;
        }
        errors.push(branchInUse);
      }
    }

    if ((ensureRemoteName && !ensureRemoteUrl) || (!ensureRemoteName && ensureRemoteUrl)) {
      errors.push({
        code: 'invalid_remote_config',
        message: 'Both ensureRemoteName and ensureRemoteUrl are required together',
      });
    }

    const shouldSetUpstream = Boolean(input?.setUpstream);
    if (contributorFork && shouldSetUpstream) {
      errors.push({
        code: 'contributor_upstream_forbidden',
        message: 'Contributor worktrees cannot configure upstream tracking',
      });
    }
    if (shouldSetUpstream) {
      const upstreamRemote = String(input?.upstreamRemote || inferredUpstream?.remote || '').trim();
      const upstreamBranch = String(input?.upstreamBranch || inferredUpstream?.branch || '').trim();

      if (!upstreamRemote || !upstreamBranch) {
        errors.push({
          code: 'upstream_incomplete',
          message: 'upstreamRemote and upstreamBranch are required when setUpstream is true',
        });
      } else {
        const remoteExists = await runGitCommand(context.primaryWorktree, ['remote', 'get-url', '--', upstreamRemote]);
        if (!remoteExists.success && (!ensureRemoteName || ensureRemoteName !== upstreamRemote)) {
          errors.push({
            code: 'remote_not_found',
            message: `Remote not found: ${upstreamRemote}`,
          });
        }
      }
    }

    return {
      ok: errors.length === 0,
      errors,
      resolved: {
        mode,
        localBranch: localBranch || null,
      },
    };
  } catch (error) {
    return {
      ok: false,
      errors: [{
        code: 'validation_failed',
        message: error instanceof Error ? error.message : 'Failed to validate worktree creation',
      }],
    };
  }
}

export async function previewWorktreeCreate(directory: string, input: WorktreeCreateInput = {}) {
  const mode = input?.mode === 'existing' ? 'existing' : 'new';
  const context = await resolveWorktreeProjectContext(directory);
  await fsp.mkdir(context.worktreeRoot, { recursive: true });
  context.worktreeRoot = await fsp.realpath(context.worktreeRoot);

  const preferredName = String(input?.worktreeName || input?.name || '').trim();
  const preferredBranchName = cleanBranchName(String(input?.branchName || '').trim());
  const candidate = await resolveCandidateDirectory(
    context.worktreeRoot,
    preferredName,
    mode === 'new' && preferredBranchName ? preferredBranchName : '',
    context.primaryWorktree
  );

  return {
    name: candidate.name,
    branch: mode === 'new' ? candidate.branch : preferredBranchName,
    path: candidate.directory,
  };
}