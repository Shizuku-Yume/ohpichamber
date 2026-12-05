import path from 'path';

import { directoryExists, assertRepositoryReachable } from './reachable-disk.js';
import { normalizeDirectoryPath } from './mutation-queue.js';
import { withGitRepositoryMutationQueue } from './repository-context.js';
import { createIntegration, normalizeIntegrateBranch } from './integrate.js';
import { createIntegrateCheckouts } from './integrate-checkouts.js';
import { createIntegratePublisher } from './integrate-publish.js';
import { listWorktreeEntries, worktreeRegistry } from './worktree-registry-server.js';
import { gitMutationTimeoutMs, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { publishWorktreeTopologyChange } from './worktree-topology.js';
import { getOhPiChamberDataPath } from './worktree-project.js';
import { isString } from '../shared/guards.js';

import type { IntegratePlanInput } from './service-contracts.js';

const trimGitLines = (value: string) => String(value || '')
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);

const normalizeIntegratePath = <Value>(value: Value, fieldName: string) => {
  const target = value === undefined ? value : normalizeDirectoryPath(value);
  if (!target || !isString(target)) {
    throw new Error(`${fieldName} is required`);
  }
  return path.resolve(target);
};

const ensureLocalIntegrateBranch = async (repoRoot: string, candidate: string) => {
  const raw = normalizeIntegrateBranch(candidate, 'targetBranch');
  if (raw === 'HEAD') {
    return 'HEAD';
  }

  const hasLocal = await runGitCommand(repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${raw}`]);
  if (hasLocal.success) {
    return raw;
  }

  if (raw.startsWith('remotes/')) {
    const remoteRef = raw.slice('remotes/'.length);
    const parts = remoteRef.split('/');
    const remote = normalizeIntegrateBranch(parts[0] || 'origin', 'remote');
    const name = normalizeIntegrateBranch(parts.slice(1).join('/'), 'branch');
    await withGitRepositoryMutationQueue(repoRoot, () => runGitCommandOrThrow(repoRoot, ['branch', '--track', name, `${remote}/${name}`], 'Failed to track remote branch'));
    return name;
  }

  const remoteCheck = await runGitCommand(repoRoot, ['show-ref', '--verify', '--quiet', `refs/remotes/origin/${raw}`]);
  if (remoteCheck.success) {
    await withGitRepositoryMutationQueue(repoRoot, () => runGitCommandOrThrow(repoRoot, ['branch', '--track', raw, `origin/${raw}`], 'Failed to track remote branch'));
    return raw;
  }

  return raw;
};

export async function computeIntegratePlan(input: IntegratePlanInput = {}) {
  const repoRoot = normalizeIntegratePath(input.repoRoot, 'repoRoot');
  const sourceBranch = normalizeIntegrateBranch(input.sourceBranch, 'sourceBranch');
  const targetBranchRaw = normalizeIntegrateBranch(input.targetBranch, 'targetBranch');
  if (sourceBranch === 'HEAD' || targetBranchRaw === 'HEAD') {
    return { repoRoot, sourceBranch, targetBranch: targetBranchRaw, commits: [] };
  }

  const targetBranch = await ensureLocalIntegrateBranch(repoRoot, targetBranchRaw);
  const cherry = await runGitCommandOrThrow(repoRoot, ['cherry', targetBranch, sourceBranch], 'Failed to compute cherry commits');
  const plus = new Set<string>();
  for (const line of trimGitLines(cherry.stdout)) {
    const match = line.match(/^\+\s+([0-9a-f]{7,40})\b/i);
    if (match) {
      plus.add(match[1] ?? '');
    }
  }

  const revList = await runGitCommandOrThrow(repoRoot, ['rev-list', '--reverse', `${targetBranch}..${sourceBranch}`], 'Failed to list commits');
  const commits = trimGitLines(revList.stdout).filter((sha) => plus.has(sha));
  return { repoRoot, sourceBranch, targetBranch, commits };
}

const integrateCheckouts = createIntegrateCheckouts({
  runGit: (cwd, args) => runGitCommand(cwd, args),
  runGitOrThrow: runGitCommandOrThrow,
  publishChange: (repoRoot) => publishWorktreeTopologyChange(repoRoot),
  registry: worktreeRegistry,
  getDataDir: getOhPiChamberDataPath,
  mutationTimeoutMs: gitMutationTimeoutMs,
  withMutationQueue: withGitRepositoryMutationQueue,
});

const integratePublisher = createIntegratePublisher({
  runGit: (cwd, args) => runGitCommand(cwd, args),
  listWorktrees: (repoRoot) => listWorktreeEntries(repoRoot),
  pathExists: directoryExists,
  withMutationQueue: withGitRepositoryMutationQueue,
});

export async function getIntegrateConflictDetails<Path>(tmpDir: Path) {
  const target = normalizeIntegratePath(tmpDir, 'tempWorktreePath');
  const [status, unmerged, diff, meta, patch] = await Promise.all([
    runGitCommand(target, ['status', '--porcelain']),
    runGitCommand(target, ['diff', '--name-only', '--diff-filter=U']),
    runGitCommand(target, ['diff', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/']),
    runGitCommand(target, ['show', '--no-patch', '--pretty=fuller', 'CHERRY_PICK_HEAD']),
    runGitCommand(target, ['show', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', 'CHERRY_PICK_HEAD']),
  ]);

  return {
    statusPorcelain: String(status.stdout || ''),
    unmergedFiles: trimGitLines(unmerged.stdout),
    diff: String(diff.stdout || diff.stderr || ''),
    currentPatchMeta: String(meta.stdout || meta.stderr || ''),
    currentPatch: String(patch.stdout || patch.stderr || ''),
  };
}

export async function isIntegrateInProgress<Path>(tmpDir: Path) {
  const target = normalizeIntegratePath(tmpDir, 'tempWorktreePath');
  const head = await runGitCommand(target, ['rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD']);
  if (!head.success) await assertRepositoryReachable(target);
  return { inProgress: head.success };
}

export const integration = createIntegration({
  runGit: (cwd, args) => runGitCommand(cwd, args),
  runGitOrThrow: runGitCommandOrThrow,
  publisher: integratePublisher,
  checkouts: integrateCheckouts,
  readDetails: getIntegrateConflictDetails,
  normalizePath: normalizeIntegratePath,
  mutationQueue: { withMutationQueue: withGitRepositoryMutationQueue },
});

export const { integrateWorktreeCommits, abortIntegrate, continueIntegrate, listIntegrateConflicts } = integration;

