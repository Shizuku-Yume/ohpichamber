import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { z } from 'zod';
import { canonicalPath, normalizeDirectoryPath, toCanonicalRepositoryDirectoryKey } from './mutation-queue.js';
import { buildGitEnv, getGitBinary, gitCommandDefaultTimeoutMs, gitMutationTimeoutMs, hasErrorFields, runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { withGitRepositoryMutationQueue } from './repository-context.js';
import { WORKTREE_BOOTSTRAP_FAILED, waitForActiveWorktreeBootstrap, worktreeBootstrapState } from './worktree-bootstrap-state.js';
import { listWorktreeEntries } from './worktree-registry-server.js';
import { execFileAsync } from './reachable-disk.js';
import { checkPathExists } from './path-exists.js';
import { resolveWorktreeProjectContext } from './worktree-project.js';
import { removeWorktree, findRegisteredWorktree, WORKTREE_BUSY_MESSAGE } from './worktree-removal.js';
import { readGitConfigValue, toTaskTitle } from './worktree-metadata.js';
import { publishWorktreeTopologyChange } from './worktree-topology.js';
import { commitSnapshot, fingerprintWorktreeRestore, readWorktreeStateTree, writeWorktreeSnapshot, applyWorktreeArchiveSnapshot, worktreeArchiveError } from './worktree-snapshot.js';
import { cleanBranchName } from './existing-branch-refs.js';
import { isNonNullObject, isString } from '../shared/guards.js';
import type { BootstrapOptions, RestoreFingerprint, WorktreeArchiveBoundOwner, WorktreeArchiveCapturedOwner, WorktreeArchiveInput, WorktreeArchiveSessionService, WorktreeLeaseControl, WorktreeProjectContext } from './service-contracts.js';

const fsp = fs.promises;

const WORKTREE_ARCHIVE_REF_PREFIX = 'refs/ohpichamber/archive/';

const WORKTREE_ARCHIVE_SUBJECT = 'OhPiChamber worktree archive';

const WORKTREE_ARCHIVE_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

const worktreeArchiveIdSchema = z.string().trim().regex(WORKTREE_ARCHIVE_ID_PATTERN);

const assertWorktreeArchiveId = (id: WorktreeArchiveInput['id']) => {
  const parsed = worktreeArchiveIdSchema.safeParse(id);
  if (!parsed.success) throw worktreeArchiveError('Invalid worktree archive id', undefined, 400);
  return parsed.data;
};

const sessionIdListSchema = z.array(z.unknown()).catch([])
  .transform((entries) => entries.flatMap((entry) => {
    const parsed = z.string().min(1).safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  }));

const worktreeArchiveRecordSchema = z.object({
  path: z.string().min(1),
  branch: z.string().catch(''),
  title: z.string().catch(''),
  archivedAt: z.number().finite().catch(0),
  sessionIds: sessionIdListSchema,
});

const parseWorktreeArchiveMessage = (message: string) => {
  const text = String(message || '');
  if (!text.startsWith(WORKTREE_ARCHIVE_SUBJECT)) return null;
  try {
    return worktreeArchiveRecordSchema.safeParse(JSON.parse(text.slice(WORKTREE_ARCHIVE_SUBJECT.length).trim())).data ?? null;
  } catch {
    return null;
  }
};

const readWorktreeArchives = async (primaryWorktree: string) => {
  const listing = await runGitCommandOrThrow(primaryWorktree, [
    'for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(parent)%00%(contents)%1e',
    WORKTREE_ARCHIVE_REF_PREFIX,
  ], 'Failed to list worktree archives');
  const branches = await runGitCommand(primaryWorktree, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/']);
  const localBranches = new Set(branches.success ? String(branches.stdout || '').split('\n').map((line) => line.trim()).filter(Boolean) : []);
  return String(listing.stdout || '').split('\x1e').flatMap((chunk) => {
    const [ref = '', commit = '', head = '', message = ''] = chunk.replace(/^\n/, '').split('\0');
    if (!ref.startsWith(WORKTREE_ARCHIVE_REF_PREFIX)) return [];
    const record = parseWorktreeArchiveMessage(message);
    if (!record) return [];
    const id = ref.slice(WORKTREE_ARCHIVE_REF_PREFIX.length);
    if (!WORKTREE_ARCHIVE_ID_PATTERN.test(id)) return [];
    return [{ id, ref, commit, head: head.split(' ')[0] || '', ...record, branchExists: Boolean(record.branch) && localBranches.has(record.branch) }];
  }).sort((a, b) => b.archivedAt - a.archivedAt);
};

const readWorktreeArchive = async (primaryWorktree: string, id: string) => {
  const archiveId = assertWorktreeArchiveId(id);
  const archive = (await readWorktreeArchives(primaryWorktree)).find((entry) => entry.id === archiveId);
  if (!archive) throw worktreeArchiveError('Worktree archive not found', 'WORKTREE_ARCHIVE_NOT_FOUND', 404);
  return archive;
};

const resolveWorktreeArchiveProjectContext = async (directory: string) => {
  try {
    return await resolveWorktreeProjectContext(directory, { tolerateWorktreeRootConfigError: true });
  } catch (error) {
    throw worktreeArchiveError(
      error instanceof Error ? error.message : 'The directory does not resolve to a Git checkout',
      undefined,
      400,
    );
  }
};

export async function listWorktreeArchives(directory: string) {
  const context = await resolveWorktreeArchiveProjectContext(directory);
  return readWorktreeArchives(context.primaryWorktree);
};

const worktreeArchivesInFlight = new Set<string>();

const isWorktreeArchiveOwnerRecord = (value: unknown): value is WorktreeArchiveCapturedOwner =>
  isNonNullObject(value)
  && 'key' in value && isNonNullObject(value.key)
  && 'hostProjectId' in value.key && isString(value.key.hostProjectId)
  && 'archiveId' in value.key && isString(value.key.archiveId)
  && 'claimId' in value && isString(value.claimId)
  && (!('binding' in value) || value.binding === undefined || isNonNullObject(value.binding));

export async function archiveWorktree(
  directory: string,
  input: WorktreeArchiveInput = {},
  options: BootstrapOptions & { worktreeWorkers?: WorktreeLeaseControl | undefined; archiveSessions?: WorktreeArchiveSessionService | undefined } = {},
) {
  const id = assertWorktreeArchiveId(input?.id);
  const worktreeDirectory = normalizeDirectoryPath(input?.directory);
  if (!worktreeDirectory) throw worktreeArchiveError('Worktree directory is required', undefined, 400);
  const { bootstrapStore, worktreeWorkers, archiveSessions } = options ?? {};
  if (!archiveSessions) {
    const context = await resolveWorktreeProjectContext(directory, { tolerateWorktreeRootConfigError: true });
    const targetCanonical = await canonicalPath(worktreeDirectory);
    return archiveRegisteredWorktree({ directory, id, worktreeDirectory, targetCanonical, context, input, options });
  }
  if (worktreeWorkers && (!(worktreeWorkers.acquire instanceof Function) || !(worktreeWorkers.release instanceof Function))) {
    throw worktreeArchiveError('Worker lifecycle control is not available', undefined, 501);
  }
  if (!(archiveSessions?.captureWorktreeArchive instanceof Function)
    || !(archiveSessions?.prepareWorktreeArchiveRemoval instanceof Function)
    || !(archiveSessions?.finishWorktreeArchive instanceof Function)
    || !(archiveSessions?.rollbackWorktreeArchive instanceof Function)
    || !(archiveSessions?.discardWorktreeArchive instanceof Function)) {
    throw worktreeArchiveError('Host archive authority is not available', 'SERVICE_UNAVAILABLE', 503);
  }
  const context = await resolveWorktreeArchiveProjectContext(directory);
  const targetCanonical = await canonicalPath(worktreeDirectory);
  if (targetCanonical === await canonicalPath(context.primaryWorktree)) {
    throw worktreeArchiveError('Cannot archive the primary workspace', undefined, 400);
  }
  if (!(await findRegisteredWorktree(context.primaryWorktree, targetCanonical))) {
    throw worktreeArchiveError('Not a worktree of this repository', undefined, 400);
  }
  if ((await readWorktreeArchives(context.primaryWorktree)).some((entry) => entry.id === id)) {
    throw worktreeArchiveError('This worktree archive id already exists', undefined, 400);
  }
  if (worktreeArchivesInFlight.has(targetCanonical)) {
    throw worktreeArchiveError('This worktree is already being archived', 'WORKTREE_ARCHIVE_IN_PROGRESS', 409);
  }
  worktreeArchivesInFlight.add(targetCanonical);
  const leaseId = randomUUID();
  let releaseLease = true;
  try {
    if (worktreeWorkers) await worktreeWorkers.acquire(worktreeDirectory, leaseId);
    await waitForActiveWorktreeBootstrap(worktreeDirectory);
    const bootstrap = worktreeBootstrapState.get(await toCanonicalRepositoryDirectoryKey(worktreeDirectory));
    if (bootstrap?.status === WORKTREE_BOOTSTRAP_FAILED && !bootstrap.hydration) {
      throw worktreeArchiveError(
        'The worktree did not finish setting up, so it cannot be archived. Delete it instead.',
        'WORKTREE_BOOTSTRAP_FAILED',
        409,
      );
    }

    const entry = await findRegisteredWorktree(context.primaryWorktree, targetCanonical);
    const folderGone = entry?.prunable === true && !(await checkPathExists(worktreeDirectory));
    let branch = '';
    if (folderGone) {
      branch = entry.branch || '';
    } else {
      const headResult = await runGitCommand(worktreeDirectory, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
      branch = headResult.success ? String(headResult.stdout || '').trim() : '';
    }
    const record = {
      path: worktreeDirectory,
      branch,
      title: (branch ? toTaskTitle(await readGitConfigValue(context.primaryWorktree, `branch.${branch}.description`)) : '')
        || toTaskTitle(z.string().catch('').parse(input?.title)),
      archivedAt: Date.now(),
      sessionIds: sessionIdListSchema.parse(input?.sessionIds),
    };
    const ref = `${WORKTREE_ARCHIVE_REF_PREFIX}${id}`;
    const message = `${WORKTREE_ARCHIVE_SUBJECT}\n\n${JSON.stringify(record)}`;
    const entryHead = entry?.head ?? '';
    const snapshot = await withGitRepositoryMutationQueue(context.primaryWorktree, async () => {
      if (folderGone) {
        const tree = (await runGitCommandOrThrow(context.primaryWorktree, ['rev-parse', `${entryHead}^{tree}`], 'Failed to read the worktree head')).stdout.trim();
        return commitSnapshot(context.primaryWorktree, { ref, message, oldValue: '', head: entryHead, tree });
      }
      return writeWorktreeSnapshot(worktreeDirectory, { ref, message, oldValue: '' });
    });
    let owner: WorktreeArchiveCapturedOwner | undefined;
    try {
      const branchResult = branch ? await runGitCommand(context.primaryWorktree, ['rev-parse', '--verify', `refs/heads/${branch}`]) : null;
      if (branchResult && !branchResult.success) throw new Error('Could not resolve the archive branch');
      owner = await archiveSessions.captureWorktreeArchive({
        projectDirectory: directory, worktreeDirectory: targetCanonical, archiveId: id,
        archiveRef: ref, snapshotCommit: snapshot.commit, claimId: leaseId,
        branchName: branch, branchOid: branchResult?.stdout?.trim() || null, archivedAt: record.archivedAt,
      });
      await archiveSessions.prepareWorktreeArchiveRemoval(owner);
      await removeWorktree(directory, { directory: worktreeDirectory, deleteLocalBranch: false }, { bootstrapStore });
    } catch (error) {
      const errorOwner = hasErrorFields(error) && 'worktreeArchiveOwner' in error && isWorktreeArchiveOwnerRecord(error.worktreeArchiveOwner)
        ? error.worktreeArchiveOwner
        : undefined;
      owner ??= errorOwner;
      const snapshotTree = (await runGitCommand(context.primaryWorktree, ['rev-parse', `${snapshot.commit}^{tree}`])).stdout?.trim();
      const intact = await checkPathExists(worktreeDirectory)
        && await findRegisteredWorktree(context.primaryWorktree, targetCanonical)
        && (await readWorktreeStateTree(worktreeDirectory).catch(() => null))?.tree === snapshotTree;
      if (owner && !errorOwner) await archiveSessions.rollbackWorktreeArchive(owner, !intact);
      if (intact) {
        const removed = await withGitRepositoryMutationQueue(context.primaryWorktree, () => (
          runGitCommand(context.primaryWorktree, ['update-ref', '-d', ref, snapshot.commit])
        ));
        if (removed.success && owner) await archiveSessions.discardWorktreeArchive(owner);
        throw error;
      }
      throw worktreeArchiveError(
        `The worktree folder could not be removed completely (${error instanceof Error ? error.message : String(error)}). It is archived; restore it once nothing holds the folder.`,
        'WORKTREE_ARCHIVE_PARTIAL', 409,
      );
    }
    const binding = await archiveSessions.finishWorktreeArchive(owner);
    const boundSet = new Set((binding.sessions || []).map((s) => isString(s) ? s : s.sessionId));
    return {
      id, ref, commit: snapshot.commit, head: snapshot.head, ...record, branchExists: Boolean(branch),
      sessionIds: record.sessionIds.filter((sessionId) => boundSet.has(sessionId)),
      sessionBinding: { status: binding.sessions.length ? 'bound' : 'verified-empty', phase: binding.phase }
    };
  } catch (error) {
    if (hasErrorFields(error) && 'releaseNotNeeded' in error && error.releaseNotNeeded === true) releaseLease = false;
    throw error;
  } finally {
    if (releaseLease && worktreeWorkers) await worktreeWorkers.release(leaseId).catch(() => undefined);
    worktreeArchivesInFlight.delete(targetCanonical);
  }
}

const archiveRegisteredWorktree = async ({ directory, id, worktreeDirectory, targetCanonical, context, input, options }: { directory: string; id: string; worktreeDirectory: string; targetCanonical: string; context: WorktreeProjectContext; input: WorktreeArchiveInput; options: BootstrapOptions }) => {
  const entry = await findRegisteredWorktree(context.primaryWorktree, targetCanonical);
  if (!entry) throw new Error('Not a worktree of this repository');
  await waitForActiveWorktreeBootstrap(worktreeDirectory);
  const bootstrap = worktreeBootstrapState.get(await toCanonicalRepositoryDirectoryKey(worktreeDirectory));
  if (bootstrap?.status === WORKTREE_BOOTSTRAP_FAILED && !bootstrap.hydration) {
    throw new Error('The worktree did not finish setting up, so it cannot be archived. Delete it instead.');
  }
  const branch = entry.branch ?? '';
  const title = (branch ? toTaskTitle(await readGitConfigValue(context.primaryWorktree, `branch.${branch}.description`)) : '')
    || toTaskTitle(z.string().catch('').parse(input?.title));
  const record = {
    path: worktreeDirectory,
    branch,
    title,
    archivedAt: Date.now(),
    sessionIds: sessionIdListSchema.parse(input?.sessionIds),
  };
  const ref = `${WORKTREE_ARCHIVE_REF_PREFIX}${id}`;
  const message = `${WORKTREE_ARCHIVE_SUBJECT}\n\n${JSON.stringify(record)}`;
  const folderGone = entry.prunable === true && !(await checkPathExists(worktreeDirectory));
  const snapshot = await withGitRepositoryMutationQueue(context.primaryWorktree, async () => {
    if (folderGone) {
      const tree = (await runGitCommandOrThrow(context.primaryWorktree, ['rev-parse', `${entry.head}^{tree}`], 'Failed to read the worktree head')).stdout.trim();
      return commitSnapshot(context.primaryWorktree, { ref, message, oldValue: '', head: entry.head ?? '', tree });
    }
    return writeWorktreeSnapshot(worktreeDirectory, { ref, message, oldValue: '' });
  });
  try {
    await removeWorktree(directory, {
      directory: worktreeDirectory,
      deleteLocalBranch: false,
      disposeInstance: input?.disposeInstance,
    }, options);
  } catch (error) {
    const snapshotTree = (await runGitCommand(context.primaryWorktree, ['rev-parse', `${snapshot.commit}^{tree}`])).stdout?.trim();
    const intact = await checkPathExists(worktreeDirectory)
      && await findRegisteredWorktree(context.primaryWorktree, targetCanonical)
      && (await readWorktreeStateTree(worktreeDirectory).catch(() => null))?.tree === snapshotTree;
    if (intact) {
      await withGitRepositoryMutationQueue(context.primaryWorktree, () => (
        runGitCommand(context.primaryWorktree, ['update-ref', '-d', ref, snapshot.commit])
      ));
      throw error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw worktreeArchiveError(
      reason === WORKTREE_BUSY_MESSAGE
        ? `The worktree folder could not be removed completely (${reason}). It is archived; restore it once nothing holds the folder.`
        : `The worktree is archived, but its folder ${worktreeDirectory} could not be deleted completely: ${reason}`,
      'WORKTREE_ARCHIVE_PARTIAL',
    );
  }
  return { id, ref, commit: snapshot.commit, head: snapshot.head, ...record, branchExists: Boolean(branch) };
};

const prospectiveWorktreeRestore = async (
  directory: string,
  archive: { head: string; commit: string },
  before: RestoreFingerprint,
) => {
  const temporary = await fsp.mkdtemp(path.join(os.tmpdir(), 'ohpichamber-restore-'));
  const checkout = path.join(temporary, 'checkout');
  let linked = false;
  try {
    const env = await buildGitEnv(directory);
    const flags = await execFileAsync(getGitBinary(), ['ls-files', '-v', '-z'], { cwd: directory, env, encoding: 'buffer', windowsHide: true, maxBuffer: 20 * 1024 * 1024, timeout: gitCommandDefaultTimeoutMs(), killSignal: 'SIGKILL' });
    if (flags.stdout.toString('utf8').split('\0').some((entry) => entry && entry[0] !== 'H'))
      throw worktreeArchiveError('The restore target has unsupported sparse or index state. The archive is kept.', 'WORKTREE_ARCHIVE_RESTORE_RECOVERY_REQUIRED', 409);
    await withGitRepositoryMutationQueue(directory, () => (
      runGitCommandOrThrow(directory, ['worktree', 'add', '--detach', checkout, before.head], 'Failed to create restore comparison checkout', { timeoutMs: gitMutationTimeoutMs() })
    ));
    linked = true;
    for (const entry of await fsp.readdir(checkout)) {
      if (entry !== '.git') await fsp.rm(path.join(checkout, entry), { recursive: true, force: true });
    }
    for (const entry of await fsp.readdir(directory)) {
      if (entry !== '.git') await fsp.cp(path.join(directory, entry), path.join(checkout, entry), { recursive: true, dereference: false, preserveTimestamps: true, verbatimSymlinks: true });
    }
    const indexPath = async (cwd: string) => {
      const result = await runGitCommandOrThrow(cwd, ['rev-parse', '--git-path', 'index'], 'Failed to resolve restore index');
      return path.resolve(cwd, result.stdout.trim());
    };
    await fsp.copyFile(await indexPath(directory), await indexPath(checkout));
    const reconstructed = await fingerprintWorktreeRestore(checkout);
    if (JSON.stringify(reconstructed) !== JSON.stringify(before))
      throw worktreeArchiveError('The restore target could not be reproduced safely. The archive is kept.', 'WORKTREE_ARCHIVE_RESTORE_RECOVERY_REQUIRED', 409);
    const conflicts = await withGitRepositoryMutationQueue(directory, () => applyWorktreeArchiveSnapshot(checkout, archive));
    const expected = await fingerprintWorktreeRestore(checkout);
    if (expected.conflicts !== conflicts) throw new Error('Restore comparison conflict state changed');
    return expected;
  } finally {
    if (linked) {
      await withGitRepositoryMutationQueue(directory, async () => {
        await runGitCommand(directory, ['worktree', 'remove', '--force', checkout]).catch(() => undefined);
        await runGitCommand(directory, ['worktree', 'prune']).catch(() => undefined);
      });
    }
    await fsp.rm(temporary, { recursive: true, force: true });
  }
};

const restoreRecoverySchema = z.object({
  mode: z.string().optional(),
  revision: z.unknown().optional(),
});
const restoreFingerprintSchema = z.looseObject({
  head: z.string(),
  tree: z.string(),
  index: z.string(),
  unmerged: z.string(),
  status: z.string(),
  conflicts: z.boolean(),
});
const parseRestoreFingerprint = (stored: string): RestoreFingerprint => {
  try {
    return restoreFingerprintSchema.parse(JSON.parse(stored));
  } catch (error) {
    if (error instanceof z.ZodError)
      throw worktreeArchiveError('The stored restore fingerprint is unreadable. The binding is kept.', 'WORKTREE_ARCHIVE_RESTORE_RECOVERY_REQUIRED', 409);
    throw error;
  }
};
const requireArchiveMethod = <Method>(method: Method | undefined, name: string): Method => {
  if (!method) throw new TypeError(`archiveSessions.${name} is not a function`);
  return method;
};

export async function restoreWorktreeArchive(
  directory: string,
  input: { id?: unknown; recovery?: unknown } = {},
  { archiveSessions }: { archiveSessions?: WorktreeArchiveSessionService | undefined } = {},
) {
  const archiveId = assertWorktreeArchiveId(input?.id);
  let worktreeDirectory = normalizeDirectoryPath(directory);
  if (!worktreeDirectory) throw worktreeArchiveError('Worktree directory is required', undefined, 400);
  const context = await resolveWorktreeArchiveProjectContext(worktreeDirectory);
  if (!archiveSessions?.prepareWorktreeArchiveRestore) throw worktreeArchiveError('Host archive authority is unavailable', 'WORKTREE_ARCHIVE_AUTHORITY_UNAVAILABLE', 503);
  const parsedRecovery = restoreRecoverySchema.safeParse(input?.recovery);
  const resume = parsedRecovery.success && parsedRecovery.data.mode === 'same_target';
  let pinnedRevision: number | undefined;
  if (resume) {
    const rawRevision = parsedRecovery.data.revision;
    if (!Number.isSafeInteger(rawRevision) || Number(rawRevision) <= 0 || !archiveSessions.resolveWorktreeArchivePinnedTarget)
      throw worktreeArchiveError('Restore revision is invalid', 'WORKTREE_ARCHIVE_TARGET_CHANGED', 409);
    pinnedRevision = Number(rawRevision);
    worktreeDirectory = await archiveSessions.resolveWorktreeArchivePinnedTarget({ projectDirectory: context.primaryWorktree, archiveId, revision: pinnedRevision });
  }
  const targetDirectory = await fsp.realpath(worktreeDirectory);
  const owner = await archiveSessions.prepareWorktreeArchiveRestore({ projectDirectory: context.primaryWorktree, targetDirectory, archiveId, recovery: resume ? undefined : input?.recovery, expectedRevision: pinnedRevision });
  let cleanup = false;
  try {
    if (owner?.binding.phase === 'finalizing') {
      if (owner.binding.sessions.some((item) => !isString(item) && item.progress !== 'restored'))
        throw worktreeArchiveError('Archive finalization is incomplete. The binding is kept.', 'WORKTREE_ARCHIVE_RESTORE_RECOVERY_REQUIRED', 409);
      const current = await runGitCommand(context.primaryWorktree, ['rev-parse', '--verify', owner.binding.archiveRef]);
      const expectedConflicts = owner.binding.expectedFingerprint ? parseRestoreFingerprint(owner.binding.expectedFingerprint).conflicts : false;
      if (owner.binding.restoreCasCompleted) {
        if (current.success) throw worktreeArchiveError('Archive finalization outcome is ambiguous. The binding is kept.', 'WORKTREE_ARCHIVE_RESTORE_RECOVERY_REQUIRED', 409);
        cleanup = true;
        return { id: input.id, conflicts: expectedConflicts, sessionBinding: { status: 'bound', phase: 'finalizing' } };
      }
      if (current.success && current.stdout.trim() !== owner.binding.snapshotCommit)
        throw worktreeArchiveError('Archive finalization outcome is ambiguous. The binding is kept.', 'WORKTREE_ARCHIVE_RESTORE_RECOVERY_REQUIRED', 409);
      if (!current.success)
        throw worktreeArchiveError('Archive finalization outcome is ambiguous. The binding is kept.', 'WORKTREE_ARCHIVE_RESTORE_RECOVERY_REQUIRED', 409);
      if (current.success) {
        owner.binding = owner.binding.restoreCasStarted
          ? owner.binding
          : await requireArchiveMethod(archiveSessions.markWorktreeArchiveRestoreCasStarted, 'markWorktreeArchiveRestoreCasStarted')(owner, owner.binding.revision);
        await withGitRepositoryMutationQueue(context.primaryWorktree, () => (
          runGitCommandOrThrow(context.primaryWorktree, ['update-ref', '-d', owner.binding.archiveRef, owner.binding.snapshotCommit], 'Failed to delete the worktree archive')
        ));
      }
      await archiveSessions.markWorktreeArchiveRestoreCasCompleted?.(owner, owner.binding.revision);
      cleanup = true;
      return { id: input.id, conflicts: expectedConflicts, sessionBinding: { status: 'bound', phase: 'finalizing' } };
    }
    const archive = await readWorktreeArchive(context.primaryWorktree, archiveId);
    if (owner && (archive.ref !== owner.binding.archiveRef || archive.commit !== owner.binding.snapshotCommit))
      throw worktreeArchiveError('Archive ref changed', 'WORKTREE_ARCHIVE_REF_CHANGED', 409);
    await waitForActiveWorktreeBootstrap(worktreeDirectory);
    const bootstrap = worktreeBootstrapState.get(await toCanonicalRepositoryDirectoryKey(worktreeDirectory));
    if (bootstrap?.status === WORKTREE_BOOTSTRAP_FAILED)
      throw worktreeArchiveError('The worktree did not finish setting up. The archive is kept.', 'WORKTREE_BOOTSTRAP_FAILED', 409);
    if (!owner) {
      const conflicts = await withGitRepositoryMutationQueue(context.primaryWorktree, async () => {
        const applied = await applyWorktreeArchiveSnapshot(worktreeDirectory, archive);
        await runGitCommandOrThrow(context.primaryWorktree, ['update-ref', '-d', archive.ref, archive.commit], 'Failed to delete the worktree archive');
        return applied;
      });
      await publishWorktreeTopologyChange(context.primaryWorktree);
      return { id: archive.id, conflicts, sessionBinding: { status: 'unbound' } };
    }
    let binding = owner.binding;
    let current = await fingerprintWorktreeRestore(worktreeDirectory);
    if (owner.recovering) {
      const old = owner.previousTargetDirectory ? await fingerprintWorktreeRestore(owner.previousTargetDirectory) : null;
      const oldPreimage = binding.preapplyFingerprint ? parseRestoreFingerprint(binding.preapplyFingerprint) : null;
      const oldExpected = binding.expectedFingerprint ? parseRestoreFingerprint(binding.expectedFingerprint) : null;
      const oldIsPreimage = old && JSON.stringify(old) === JSON.stringify(oldPreimage);
      const oldIsExpected = old && JSON.stringify(old) === JSON.stringify(oldExpected);
      if (old && ((oldIsPreimage && !binding.applyAttempted) || (oldIsExpected && !oldIsPreimage)))
        throw worktreeArchiveError('The original restore target is not ambiguous.', 'WORKTREE_ARCHIVE_TARGET_CHANGED', 409);
      if (JSON.stringify(current) !== JSON.stringify(oldPreimage))
        throw worktreeArchiveError('The recovery checkout does not match the captured preimage.', 'WORKTREE_ARCHIVE_RESTORE_RECOVERY_REQUIRED', 409);
      const expected = await prospectiveWorktreeRestore(worktreeDirectory, archive, current);
      binding = await requireArchiveMethod(archiveSessions.pinWorktreeArchiveRestore, 'pinWorktreeArchiveRestore')(owner, { preapplyHead: current.head, preapplyFingerprint: current, expectedFingerprint: expected });
    } else if (!binding.targetWorkspaceId) {
      const expected = await prospectiveWorktreeRestore(worktreeDirectory, archive, current);
      binding = await requireArchiveMethod(archiveSessions.pinWorktreeArchiveRestore, 'pinWorktreeArchiveRestore')(owner, { preapplyHead: current.head, preapplyFingerprint: current, expectedFingerprint: expected });
    }
    current = await fingerprintWorktreeRestore(worktreeDirectory);
    const preimage = binding.preapplyFingerprint ? parseRestoreFingerprint(binding.preapplyFingerprint) : null;
    const expected: RestoreFingerprint = binding.expectedFingerprint ? parseRestoreFingerprint(binding.expectedFingerprint) : await prospectiveWorktreeRestore(worktreeDirectory, archive, current);
    if (JSON.stringify(current) === JSON.stringify(preimage)) {
      if (binding.applyAttempted)
        throw Object.assign(worktreeArchiveError('Restore state is ambiguous. The archive is kept.', 'WORKTREE_ARCHIVE_RESTORE_RECOVERY_REQUIRED', 409), { details: { revision: binding.revision, recoveryHead: binding.preapplyHead } });
      binding = await requireArchiveMethod(archiveSessions.markWorktreeArchiveRestoreAttempted, 'markWorktreeArchiveRestoreAttempted')(owner, binding.revision);
      await withGitRepositoryMutationQueue(context.primaryWorktree, () => applyWorktreeArchiveSnapshot(worktreeDirectory, archive));
      current = await fingerprintWorktreeRestore(worktreeDirectory);
      if (JSON.stringify(current) !== JSON.stringify(expected))
        throw worktreeArchiveError('Restore result differs from the captured result. The archive is kept.', 'WORKTREE_ARCHIVE_RESTORE_RECOVERY_REQUIRED', 409);
    } else if (JSON.stringify(current) !== JSON.stringify(expected)) {
      throw Object.assign(worktreeArchiveError('Restore state is ambiguous. The archive is kept.', 'WORKTREE_ARCHIVE_RESTORE_RECOVERY_REQUIRED', 409), { details: { revision: binding.revision, recoveryHead: binding.preapplyHead } });
    }
    binding = await requireArchiveMethod(archiveSessions.finishWorktreeArchiveRestore, 'finishWorktreeArchiveRestore')(owner);
    binding = await requireArchiveMethod(archiveSessions.finalizeWorktreeArchiveRestore, 'finalizeWorktreeArchiveRestore')(owner, binding.revision);
    binding = await requireArchiveMethod(archiveSessions.markWorktreeArchiveRestoreCasStarted, 'markWorktreeArchiveRestoreCasStarted')(owner, binding.revision);
    await withGitRepositoryMutationQueue(context.primaryWorktree, () => (
      runGitCommandOrThrow(context.primaryWorktree, ['update-ref', '-d', archive.ref, archive.commit], 'Failed to delete the worktree archive')
    ));
    await requireArchiveMethod(archiveSessions.markWorktreeArchiveRestoreCasCompleted, 'markWorktreeArchiveRestoreCasCompleted')(owner, binding.revision);
    cleanup = true;
    await publishWorktreeTopologyChange(context.primaryWorktree);
    return { id: archive.id, conflicts: expected.conflicts, sessionBinding: { status: 'bound', phase: 'finalizing' } };
  } finally {
    if (owner) {
      await archiveSessions.releaseWorktreeArchiveRestore?.(owner);
      if (cleanup) await archiveSessions.cleanupWorktreeArchiveRestore?.(owner);
    }
  }
}

const deleteArchiveRefs = async (
  directory: string,
  archiveRef: string,
  snapshotCommit: string,
  branchRef: string | null,
  branchOid: string | null | undefined,
) => {
  const env = await buildGitEnv(directory);
  const commands = `start\ndelete ${archiveRef} ${snapshotCommit}\n${branchRef ? `delete ${branchRef} ${branchOid}\n` : ''}prepare\ncommit\n`;
  await new Promise<void>((resolve, reject) => {
    const child = spawn(getGitBinary(), ['update-ref', '--stdin'], { cwd: directory, env, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(worktreeArchiveError(`Archive ref transaction failed: ${stderr.trim()}`, 'WORKTREE_ARCHIVE_REF_CHANGED', 409)));
    child.stdin.on('error', () => { });
    child.stdin.end(commands);
  });
};

export async function deleteWorktreeArchive(
  directory: string,
  input: { id?: unknown; deleteBranch?: unknown } = {},
  { archiveSessions }: { archiveSessions?: WorktreeArchiveSessionService | undefined } = {},
) {
  const archiveId = assertWorktreeArchiveId(input?.id);
  const context = await resolveWorktreeArchiveProjectContext(directory);
  if (!archiveSessions?.prepareWorktreeArchiveDelete) throw worktreeArchiveError('Host archive authority is unavailable', 'WORKTREE_ARCHIVE_AUTHORITY_UNAVAILABLE', 503);
  const initialOwner = await archiveSessions.prepareWorktreeArchiveDelete({ projectDirectory: context.primaryWorktree, archiveId });
  let owner: WorktreeArchiveBoundOwner | undefined;
  let cleanup = false;
  try {
    if (initialOwner?.binding.phase === 'finalizing') {
      const claimed = await requireArchiveMethod(archiveSessions.claimWorktreeArchiveDelete, 'claimWorktreeArchiveDelete')(initialOwner);
      owner = claimed;
      const current = await runGitCommand(context.primaryWorktree, ['rev-parse', '--verify', claimed.binding.archiveRef]);
      if (current.success || !claimed.binding.deleteCasCompleted || claimed.binding.sessions.some((item) => !isString(item) && item.progress !== 'deleted'))
        throw worktreeArchiveError('Archive deletion outcome is ambiguous. The binding is kept.', 'WORKTREE_ARCHIVE_DELETE_RECOVERY_REQUIRED', 409);
      if (claimed.binding.deleteBranchRequested) {
        const branchRef = `refs/heads/${claimed.binding.branchName}`;
        const branch = await runGitCommand(context.primaryWorktree, ['rev-parse', '--verify', branchRef]);
        if (branch.success) throw worktreeArchiveError('Archive deletion outcome is ambiguous. The binding is kept.', 'WORKTREE_ARCHIVE_DELETE_RECOVERY_REQUIRED', 409);
      }
      cleanup = true;
      return { id: archiveId, branchDeleted: Boolean(claimed.binding.deleteBranchRequested), sessionBinding: { status: 'bound' } };
    }
    const archive = await readWorktreeArchive(context.primaryWorktree, archiveId);
    if (initialOwner && (archive.ref !== initialOwner.binding.archiveRef || archive.commit !== initialOwner.binding.snapshotCommit))
      throw worktreeArchiveError('Archive ref changed', 'WORKTREE_ARCHIVE_REF_CHANGED', 409);
    const branch = initialOwner ? initialOwner.binding.branchName : archive.branch;
    const branchOid = initialOwner ? initialOwner.binding.branchOid : null;
    if (input.deleteBranch === true && (!branch || (initialOwner && !branchOid)))
      throw worktreeArchiveError('The archived branch identity is unavailable', 'WORKTREE_ARCHIVE_BRANCH_CHANGED', 409);
    const branchRef = input.deleteBranch === true && branch ? `refs/heads/${branch}` : null;
    const preflightBranch = async () => {
      if (!branchRef) return;
      const checkedOut = (await listWorktreeEntries(context.primaryWorktree)).some((entry) => cleanBranchName(String(entry.branchRef || entry.branch || '').trim()) === branch);
      if (checkedOut) throw worktreeArchiveError('The archived branch is checked out', 'WORKTREE_ARCHIVE_BRANCH_IN_USE', 409);
      const current = await runGitCommand(context.primaryWorktree, ['rev-parse', '--verify', branchRef]);
      if (!current.success || (branchOid && current.stdout.trim() !== branchOid)) throw worktreeArchiveError('The archived branch changed', 'WORKTREE_ARCHIVE_BRANCH_CHANGED', 409);
      return current.stdout.trim();
    };
    const exactBranchOid = await preflightBranch();
    if (initialOwner) owner = await requireArchiveMethod(archiveSessions.claimWorktreeArchiveDelete, 'claimWorktreeArchiveDelete')(initialOwner);
    if (owner) {
      let binding = await requireArchiveMethod(archiveSessions.deleteWorktreeArchiveSessions, 'deleteWorktreeArchiveSessions')(owner);
      await preflightBranch();
      binding = await requireArchiveMethod(archiveSessions.finalizeWorktreeArchiveDelete, 'finalizeWorktreeArchiveDelete')(owner, binding.revision, input.deleteBranch === true);
      await withGitRepositoryMutationQueue(context.primaryWorktree, () => (
        deleteArchiveRefs(context.primaryWorktree, archive.ref, archive.commit, branchRef, branchOid ?? exactBranchOid)
      ));
      await requireArchiveMethod(archiveSessions.markWorktreeArchiveDeleteCasCompleted, 'markWorktreeArchiveDeleteCasCompleted')(owner, binding.revision);
      cleanup = true;
    } else {
      await preflightBranch();
      await withGitRepositoryMutationQueue(context.primaryWorktree, () => (
        deleteArchiveRefs(context.primaryWorktree, archive.ref, archive.commit, branchRef, branchOid ?? exactBranchOid)
      ));
    }
    return { id: archive.id, branchDeleted: Boolean(branchRef), sessionBinding: { status: owner ? 'bound' : 'unbound' } };
  } finally {
    if (owner?.claimId) {
      await archiveSessions.releaseWorktreeArchiveRestore?.(owner);
      if (cleanup) await archiveSessions.cleanupWorktreeArchiveRestore?.(owner);
    }
  }
}
