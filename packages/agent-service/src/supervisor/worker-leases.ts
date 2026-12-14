import { realpath } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import { WorkerOperationError, type SpareWorker, type WorkerEntry, type WorktreeLeaseAcquireResult } from './worker-registry-types.ts';

type WorktreeLease = { leaseId: string; canonicalDirectory: string; released: string[] };
type PendingWorktreeLeaseAcquire = { directory: string; cancelled: boolean };
type RelocationFence = { sessionId: string; sourceCanonical: string; destinationCanonical: string };

const WORKTREE_LEASE_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

// Segment-safe containment: `/work/a` is not inside `/work/ab`.
export const isInsideOrSameDirectory = (root: string, target: string): boolean => {
  const path = relative(root, target);
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
};

export class WorkerLeases {
  // Pending ids exist only for the lifetime of their acquire promise. A release
  // cancels a canonicalization still in flight without leaving a tombstone.
  private readonly pendingWorktreeLeaseAcquires = new Map<string, PendingWorktreeLeaseAcquire>();
  private readonly worktreeLeases = new Map<string, WorktreeLease>();
  private readonly relocationFences = new Map<string, RelocationFence>();
  private leaseMutation: Promise<void> = Promise.resolve();
  private readonly canonicalizeDirectory: (directory: string) => Promise<string>;

  constructor(
    private readonly workerEntries: ReadonlyMap<string, WorkerEntry>,
    private readonly spareWorkers: SpareWorker[],
    private readonly stopLeasedWorker: (entry: WorkerEntry, leaseDirectory: string) => Promise<string | null>,
    canonicalizeDirectory?: (directory: string) => Promise<string>,
  ) {
    this.canonicalizeDirectory = canonicalizeDirectory ?? realpath;
  }

  clear(): void {
    this.worktreeLeases.clear();
    this.relocationFences.clear();
  }

  /** A fast refusal for admission; `launch` checks again at its last synchronous point before `spawn`. */
  assertWorktreeLeaseAllows(cwd: string): void {
    for (const lease of this.worktreeLeases.values()) {
      if (isInsideOrSameDirectory(lease.canonicalDirectory, cwd)
        || isInsideOrSameDirectory(cwd, lease.canonicalDirectory)) {
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The worktree lease directory overlaps the requested directory', { leaseId: lease.leaseId });
      }
    }
  }

  /**
   * Releases every worker at or inside `directory` before the Host removes it,
   * and keeps new ones out until release. The Host id is reserved for this
   * acquire promise before asynchronous canonicalization, so DELETE can cancel
   * that pending request without a tombstone. Canonicalization stays outside
   * the mutation chain; overlap, fence install and `workerEntries` snapshot are
   * one synchronous block inside it.
   */
  async acquireWorktreeLease(leaseId: string, directory: string): Promise<WorktreeLeaseAcquireResult> {
    if (typeof leaseId !== 'string' || !WORKTREE_LEASE_ID_PATTERN.test(leaseId)) {
      throw new WorkerOperationError(400, 'INVALID_REQUEST', 'Lease id is invalid');
    }
    if (typeof directory !== 'string' || !directory || !isAbsolute(directory)) {
      throw new WorkerOperationError(400, 'INVALID_REQUEST', 'Worktree directory must be absolute');
    }
    const pending = { directory, cancelled: false };
    const named = this.worktreeLeases.get(leaseId);
    const acquiring = this.pendingWorktreeLeaseAcquires.get(leaseId);
    if (named || acquiring) {
      throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'A lease with this id is already being acquired', {
        leaseId,
        directory: named?.canonicalDirectory ?? acquiring?.directory ?? directory,
      });
    }
    this.pendingWorktreeLeaseAcquires.set(leaseId, pending);

    try {
      let canonicalDirectory: string;
      try {
        canonicalDirectory = await this.canonicalizeDirectory(directory);
      } catch {
        throw new WorkerOperationError(400, 'INVALID_REQUEST', 'Worktree directory does not resolve');
      }
      return await this.withLeaseMutation(async () => {
        if (pending.cancelled) {
          throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The lease acquisition was cancelled', { leaseId, directory });
        }
        const current = this.worktreeLeases.get(leaseId);
        if (current) {
          throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'A lease with this id already exists', { leaseId, directory: current.canonicalDirectory });
        }
        for (const lease of this.worktreeLeases.values()) {
          if (isInsideOrSameDirectory(lease.canonicalDirectory, canonicalDirectory)
            || isInsideOrSameDirectory(canonicalDirectory, lease.canonicalDirectory)) {
            throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The requested directory overlaps an existing worktree lease', { leaseId: lease.leaseId, directory: lease.canonicalDirectory });
          }
        }
        for (const fence of this.relocationFences.values()) {
          if (isInsideOrSameDirectory(canonicalDirectory, fence.destinationCanonical)
            || isInsideOrSameDirectory(fence.destinationCanonical, canonicalDirectory)
            || isInsideOrSameDirectory(canonicalDirectory, fence.sourceCanonical)
            || isInsideOrSameDirectory(fence.sourceCanonical, canonicalDirectory)) {
            throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The requested directory is inside an active session relocation', {
              leaseId,
              directory: canonicalDirectory,
              relocationSessionId: fence.sessionId,
            });
          }
        }
        const lease: WorktreeLease = { leaseId, canonicalDirectory, released: [] };
        this.worktreeLeases.set(leaseId, lease);
        try {
          // No await separates the fence install above from this snapshot: a start
          // admitted before the lease is either in `workerEntries` here, or its
          // pre-spawn check sees the fence.
          const snapshot = [...this.workerEntries.values()]
            .filter(entry => isInsideOrSameDirectory(canonicalDirectory, entry.input.cwd));
          for (const entry of snapshot) {
            const stopped = await this.stopLeasedWorker(entry, canonicalDirectory);
            if (stopped !== null) lease.released.push(stopped);
          }
          for (let i = this.spareWorkers.length - 1; i >= 0; i -= 1) {
            const spare = this.spareWorkers[i];
            if (isInsideOrSameDirectory(canonicalDirectory, spare.cwd)
              || isInsideOrSameDirectory(spare.cwd, canonicalDirectory)) {
              this.spareWorkers.splice(i, 1);
              spare.retired = true;
              if (spare.child.exitCode === null && spare.child.signalCode === null) spare.child.kill('SIGTERM');
            }
          }
          return { leaseId, released: [...lease.released] };
        } catch (error) {
          // A refusal creates no lease; earlier idle workers stay stopped and
          // their sessions reopen cold. No atomic rollback is claimed.
          if (this.worktreeLeases.get(leaseId) === lease) this.worktreeLeases.delete(leaseId);
          throw error;
        }
      });
    } finally {
      await this.withLeaseMutation(async () => {
        if (this.pendingWorktreeLeaseAcquires.get(leaseId) === pending) this.pendingWorktreeLeaseAcquires.delete(leaseId);
      });
    }
  }

  /** Idempotent: an unknown id is a no-op; a pending canonicalization is cancelled. */
  releaseWorktreeLease(leaseId: string): Promise<void> {
    return this.withLeaseMutation(async () => {
      const pending = this.pendingWorktreeLeaseAcquires.get(leaseId);
      if (pending) pending.cancelled = true;
      this.worktreeLeases.delete(leaseId);
    });
  }

  /**
   * Installs a mutual fence protecting destination and source directories
   * BEFORE any session files are moved on disk during relocation.
   * Synchronized through `withLeaseMutation` so concurrent worktree lease
   * acquires cannot interleave with the file move.
   */
  async acquireRelocationFence(
    sessionId: string,
    sourceDirectory: string,
    destinationDirectory: string,
  ): Promise<{ release: () => Promise<void> }> {
    let sourceCanonical: string;
    let destinationCanonical: string;
    try {
      sourceCanonical = await this.canonicalizeDirectory(sourceDirectory);
    } catch {
      sourceCanonical = sourceDirectory;
    }
    try {
      destinationCanonical = await this.canonicalizeDirectory(destinationDirectory);
    } catch {
      destinationCanonical = destinationDirectory;
    }

    return await this.withLeaseMutation(async () => {
      for (const lease of this.worktreeLeases.values()) {
        if (isInsideOrSameDirectory(lease.canonicalDirectory, destinationCanonical)
          || isInsideOrSameDirectory(destinationCanonical, lease.canonicalDirectory)
          || isInsideOrSameDirectory(lease.canonicalDirectory, sourceCanonical)
          || isInsideOrSameDirectory(sourceCanonical, lease.canonicalDirectory)) {
          throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The relocation directory overlaps an existing worktree lease', { leaseId: lease.leaseId, directory: lease.canonicalDirectory });
        }
      }
      for (const [leaseId, pending] of this.pendingWorktreeLeaseAcquires) {
        if (isInsideOrSameDirectory(pending.directory, destinationCanonical)
          || isInsideOrSameDirectory(destinationCanonical, pending.directory)
          || isInsideOrSameDirectory(pending.directory, sourceCanonical)
          || isInsideOrSameDirectory(sourceCanonical, pending.directory)) {
          throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The relocation directory overlaps a pending lease acquisition', { leaseId, directory: pending.directory });
        }
      }
      const existing = this.relocationFences.get(sessionId);
      if (existing) {
        throw new WorkerOperationError(409, 'COMMAND_IN_FLIGHT', 'The session already has a relocation in flight', { sessionId });
      }

      const fence: RelocationFence = { sessionId, sourceCanonical, destinationCanonical };
      this.relocationFences.set(sessionId, fence);

      let released = false;
      return {
        release: async () => {
          if (released) return;
          released = true;
          await this.withLeaseMutation(async () => {
            if (this.relocationFences.get(sessionId) === fence) {
              this.relocationFences.delete(sessionId);
            }
          });
        },
      };
    });
  }

  private async withLeaseMutation<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.leaseMutation;
    const finished = Promise.withResolvers<void>();
    this.leaseMutation = finished.promise;
    try {
      await previous;
      return await operation();
    } finally {
      finished.resolve();
    }
  }
}
