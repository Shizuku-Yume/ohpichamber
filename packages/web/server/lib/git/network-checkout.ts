import crypto from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import os from 'node:os';
import {
  CLEANUP_TIMEOUT_MS, errorFields, requiredErrorFields, operationError, terminal, cancellationResult,
  awaitPhase, awaitMutation,
} from './network-execution.js';
import type { BinaryLike } from 'node:crypto';
import type { Stats } from 'node:fs';
import type { NetworkCommands } from './network-commands.js';
import type {
  CheckoutActionsPlan, CheckoutTrustInput, Completion, CopiedCheckoutEntry, ExecutionControls, LstatSnapshot,
  PostCheckoutHookAction,
} from './network-execution-contracts.js';
import type { NetworkInputs } from './network-execution.js';

const commandAction = (action: Awaited<ReturnType<CheckoutTrustInput['inspect']>>['actions'][number]) => {
  if (action.kind === 'post-checkout-hook') throw new TypeError('Checkout command is missing');
  return action;
};
const hookAction = (action: Awaited<ReturnType<CheckoutTrustInput['inspect']>>['actions'][number]) => {
  if (action.kind !== 'post-checkout-hook') throw new TypeError('Checkout hook is missing');
  return action;
};

const fileIdentity = (stats: Stats) => `${stats.dev}:${stats.ino}`;
export const directoryIdentity = (stats: Stats, birthtimeHolds: boolean) => (birthtimeHolds
  ? `${fileIdentity(stats)}:${stats.birthtimeMs}` : fileIdentity(stats));
const lstatSnapshot = (stats: Stats) => ({
  identity: fileIdentity(stats),
  mode: stats.mode,
  size: stats.size,
  mtimeMs: stats.mtimeMs,
  ctimeMs: stats.ctimeMs,
});
const sameLstat = (stats: Stats, snapshot: LstatSnapshot) => stats
  && fileIdentity(stats) === snapshot.identity
  && stats.mode === snapshot.mode
  && stats.size === snapshot.size
  && stats.mtimeMs === snapshot.mtimeMs
  && stats.ctimeMs === snapshot.ctimeMs;
const contentDigest = (value: BinaryLike) => crypto.createHash('sha256').update(value).digest('base64url');

type CheckoutOptions = NetworkInputs<'fsImpl' | 'pathImpl' | 'platform' | 'inheritedEnv'>;

export type NetworkCheckout = ReturnType<typeof createNetworkCheckout>;

export function createNetworkCheckout(
  { fsImpl, pathImpl, platform, inheritedEnv }: CheckoutOptions,
  run: NetworkCommands['run'],
) {
  const copyCheckout = async (source: string, destination: string, copiedEntries: CopiedCheckoutEntry[], controls: ExecutionControls, deadline: number, birthtimeHolds: boolean): Promise<void> => {
    const entries = await awaitPhase(() => fsImpl.readdir(source), controls, deadline);
    for (const entry of entries) {
      const sourcePath = pathImpl.join(source, entry);
      const destinationPath = pathImpl.join(destination, entry);
      const sourceStats = await awaitPhase(() => fsImpl.lstat(sourcePath), controls, deadline);
      if (sourceStats.isDirectory()) {
        await awaitMutation(() => fsImpl.mkdir(destinationPath), controls, deadline, async () => {
          copiedEntries.push({ path: destinationPath, kind: 'directory', identity: directoryIdentity(await fsImpl.lstat(destinationPath), birthtimeHolds) });
        });
        await copyCheckout(sourcePath, destinationPath, copiedEntries, controls, deadline, birthtimeHolds);
      } else if (sourceStats.isSymbolicLink()) {
        const link = await awaitPhase(() => fsImpl.readlink(sourcePath), controls, deadline);
        await awaitMutation(() => fsImpl.symlink(link, destinationPath), controls, deadline, async () => {
          copiedEntries.push({ path: destinationPath, kind: 'symlink', snapshot: lstatSnapshot(await fsImpl.lstat(destinationPath)), link });
        });
      } else if (sourceStats.isFile()) {
        await awaitMutation(() => fsImpl.copyFile(sourcePath, destinationPath, fsConstants.COPYFILE_EXCL), controls, deadline, async () => {
          copiedEntries.push({
            path: destinationPath,
            kind: 'file',
            snapshot: lstatSnapshot(await fsImpl.lstat(destinationPath)),
            contentDigest: contentDigest(await fsImpl.readFile(destinationPath)),
          });
        });
      } else {
        throw operationError('CONFLICT', 'Clone checkout contains an unsupported filesystem entry', 409);
      }
    }
  };

  const checkoutMatches = async (quarantined: string, destination: string, destinationIdentity: string | undefined, copiedEntries: CopiedCheckoutEntry[], birthtimeHolds: boolean) => {
    const rootStats = await fsImpl.lstat(quarantined);
    if (!rootStats.isDirectory() || directoryIdentity(rootStats, birthtimeHolds) !== destinationIdentity) return false;
    const expected = new Map(copiedEntries.map((entry) => [pathImpl.relative(destination, entry.path), entry]));
    const inspect = async (directory: string, relativeDirectory = ''): Promise<boolean> => {
      const names = await fsImpl.readdir(directory);
      for (const name of names) {
        const relative = relativeDirectory ? pathImpl.join(relativeDirectory, name) : name;
        const entry = expected.get(relative);
        if (!entry) return false;
        const entryPath = pathImpl.join(directory, name);
        const stats = await fsImpl.lstat(entryPath);
        if (entry.kind === 'directory') {
          if (!stats.isDirectory() || directoryIdentity(stats, birthtimeHolds) !== entry.identity || !await inspect(entryPath, relative)) return false;
        } else if (!sameLstat(stats, entry.snapshot)) {
          return false;
        } else if (entry.kind === 'symlink') {
          if (!stats.isSymbolicLink() || await fsImpl.readlink(entryPath) !== entry.link) return false;
        } else if (!stats.isFile() || contentDigest(await fsImpl.readFile(entryPath)) !== entry.contentDigest) {
          return false;
        }
        expected.delete(relative);
      }
      return true;
    };
    return await inspect(quarantined) && expected.size === 0;
  };

  const quarantineAndClean = async (target: string, operationId: string, matches: (moved: string) => Promise<boolean>) => {
    const quarantine = await fsImpl.mkdtemp(pathImpl.join(
      pathImpl.dirname(target), `.ohpichamber-quarantine-${operationId}-`,
    ));
    const moved = pathImpl.join(quarantine, 'object');
    try {
      await fsImpl.rename(target, moved);
    } catch (cause) {
      const error = errorFields(cause);
      try { await fsImpl.rm(quarantine, { recursive: true, force: true }); } catch { void 0; }
      if (error?.code === 'ENOENT') return { removed: true, changed: false, failed: false };
      return { removed: false, changed: false, failed: true };
    }
    let owned = false;
    try { owned = await matches(moved); } catch { void 0; }
    if (owned) {
      try {
        await fsImpl.rm(quarantine, { recursive: true, force: true });
        return { removed: true, changed: false, failed: false };
      } catch {
        return { removed: false, changed: false, failed: true };
      }
    }
    try {
      try {
        await fsImpl.lstat(target);
        return { removed: false, changed: true, failed: true };
      } catch (cause) {
        if (errorFields(cause)?.code !== 'ENOENT') return { removed: false, changed: true, failed: true };
      }
      await fsImpl.rename(moved, target);
      await fsImpl.rm(quarantine, { recursive: true, force: true });
      return { removed: false, changed: true, failed: false };
    } catch {
      return { removed: false, changed: true, failed: true };
    }
  };

  const snapshotCheckoutHook = async (action: PostCheckoutHookAction, operationId: string, controls: ExecutionControls, deadline: number) => {
    const root = await awaitPhase(
      () => fsImpl.mkdtemp(pathImpl.join(os.tmpdir(), `ohpichamber-checkout-hook-${operationId}-`)),
      controls,
      deadline,
    );
    try {
      await awaitMutation(() => fsImpl.chmod(root, 0o700), controls, deadline);
      const snapshotPath = pathImpl.join(root, 'post-checkout');
      await awaitMutation(
        () => fsImpl.writeFile(snapshotPath, action.content, { flag: 'wx', mode: 0o500 }),
        controls,
        deadline,
      );
      await awaitMutation(() => fsImpl.chmod(snapshotPath, 0o500), controls, deadline);
      const handle = await awaitPhase(
        () => fsImpl.open(snapshotPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW),
        controls,
        deadline,
      );
      try {
        const stats = await awaitPhase(() => handle.stat(), controls, deadline);
        const bytes = await awaitPhase(() => handle.readFile(), controls, deadline);
        if (!stats.isFile() || (platform !== 'win32' && (stats.mode & 0o077) !== 0)
          || contentDigest(bytes) !== action.contentDigest) {
          throw operationError('STALE_CONFIG', 'Checkout hook snapshot verification failed', 409);
        }
      } finally {
        await handle.close().catch(() => { });
      }
      return { root, path: snapshotPath };
    } catch (error) {
      await awaitPhase(() => fsImpl.rm(root, { recursive: true, force: true }), undefined, Date.now() + CLEANUP_TIMEOUT_MS).catch(() => { });
      throw error;
    }
  };

  const executeCheckoutActions = async (plan: CheckoutActionsPlan, controls: ExecutionControls, deadline: number | undefined): Promise<Completion> => {
    const checkoutDeadline = Number(deadline);
    const snapshotRoots: string[] = [];
    let result: Completion;
    let cleanupFailed = false;
    try {
      const inspected = await awaitPhase(() => plan.inspect(), controls, checkoutDeadline);
      if (inspected.digest !== plan.actionDigest) {
        return terminal('conflicted', 'STALE_CONFIG', 'Checkout actions changed; nothing was run');
      }
      await controls.markStepCompleted('validated');
      for (const action of inspected.actions) {
        const snapshot = action.kind === 'post-checkout-hook'
          ? await snapshotCheckoutHook(action, plan.operationId, controls, checkoutDeadline)
          : null;
        if (snapshot) snapshotRoots.push(snapshot.root);
        const invocation = snapshot
          ? { binary: snapshot.path, args: [plan.nullRef, plan.headSha, '1'] }
          : { binary: platform === 'win32' ? (inheritedEnv.ComSpec || 'cmd.exe') : '/bin/sh', args: platform === 'win32' ? ['/d', '/s', '/c', commandAction(action).command] : ['-c', commandAction(action).command] };
        const result = await run({
          ...invocation,
          cwd: plan.directory,
          env: snapshot ? { ...inheritedEnv, GIT_DIR: hookAction(action).gitDir, GIT_WORK_TREE: hookAction(action).workTree } : { ...inheritedEnv },
          controls,
          deadline: checkoutDeadline,
        });
        if (result.code !== 0 || result.cancelled || result.timedOut) {
          throw operationError(result.timedOut ? 'TIMEOUT' : result.cancelled ? 'CANCELLED' : 'UNKNOWN', 'Checkout action failed', 500, result);
        }
      }
      result = { state: 'succeeded' };
    } catch (cause) {
      const error = requiredErrorFields(cause);
      result = error.cancelled || error.timedOut || controls.isCancellationRequested()
        ? cancellationResult(plan, controls, error)
        : terminal(error.code === 'STALE_CONFIG' ? 'conflicted' : 'failed', error.code === 'STALE_CONFIG' ? 'STALE_CONFIG' : 'UNKNOWN', 'Checkout action failed');
    } finally {
      for (const root of snapshotRoots) {
        try {
          await awaitPhase(() => fsImpl.rm(root, { recursive: true, force: true }), undefined, Date.now() + CLEANUP_TIMEOUT_MS);
        } catch {
          cleanupFailed = true;
        }
      }
    }
    if (cleanupFailed && result.state === 'succeeded') return terminal('failed', 'UNKNOWN', 'Checkout hook cleanup failed');
    return result;
  };

  return { copyCheckout, checkoutMatches, quarantineAndClean, executeCheckoutActions };
}
