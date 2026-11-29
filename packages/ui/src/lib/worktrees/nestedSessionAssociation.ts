import { normalizePath } from '@/lib/pathNormalization';
import { checkoutHoldsDirectory } from './worktreePaths';

export type NestedSessionAssociation = {
  projectId: string;
  projectRoot: string;
  directory: string;
};

export type NestedSessionCandidate = {
  id: string;
  directory: string;
  repository: string;
};

type ProjectLike = { id: string; path: string };
type SessionLike = {
  sessionId: string;
  parentSessionId?: string | undefined;
  archivedAt?: number | undefined;
};

type ListRow = { path?: string | undefined; prunable?: boolean | undefined };
export type NestedWorktreeListing = (repository: string) => Promise<readonly ListRow[]>;

const holdsNestedCheckout = (linked: ReadonlySet<string> | undefined, directory: string): boolean => {
  if (!linked) return false;
  for (const checkout of linked) {
    if (checkoutHoldsDirectory(checkout, directory)) return true;
  }
  return false;
};

export const resolveNestedAssociationOwner = (
  projects: readonly ProjectLike[],
  repository: string,
): { projectId: string; projectRoot: string } | null => {
  const normalizedRepository = normalizePath(repository);
  if (!normalizedRepository) return null;
  let owner: ProjectLike | null = null;
  let ownerRoot: string | null = null;
  for (const project of projects) {
    const projectRoot = normalizePath(project.path);
    if (!projectRoot || projectRoot === normalizedRepository) continue;
    if (!checkoutHoldsDirectory(projectRoot, normalizedRepository)) continue;
    if (!ownerRoot || projectRoot.length > ownerRoot.length) {
      owner = project;
      ownerRoot = projectRoot;
    }
  }
  return owner && ownerRoot ? { projectId: owner.id, projectRoot: ownerRoot } : null;
};

export const findNestedSessionCandidates = (
  inputs: readonly {
    session: SessionLike;
    directory: string | null;
    repository: string | null;
  }[],
  projects: readonly ProjectLike[],
  knownDirectories: ReadonlySet<string>,
): NestedSessionCandidate[] => {
  const candidates: NestedSessionCandidate[] = [];
  for (const { session, directory, repository } of inputs) {
    if (session.parentSessionId || session.archivedAt !== undefined) continue;
    const normalizedDirectory = normalizePath(directory);
    const normalizedRepository = normalizePath(repository);
    if (!normalizedDirectory || !normalizedRepository) continue;
    if (checkoutHoldsDirectory(normalizedRepository, normalizedDirectory)) continue;
    let admitted = false;
    for (const root of knownDirectories) {
      if (checkoutHoldsDirectory(root, normalizedDirectory)) { admitted = true; break; }
    }
    if (admitted) continue;
    if (!resolveNestedAssociationOwner(projects, normalizedRepository)) continue;
    candidates.push({ id: session.sessionId, directory: normalizedDirectory, repository: normalizedRepository });
  }
  return candidates;
};

export const listedLinkedWorktrees = (
  repository: string,
  rows: readonly ListRow[],
): ReadonlySet<string> => {
  const normalizedRepository = normalizePath(repository);
  const first = normalizePath(rows[0]?.path ?? null);
  if (!normalizedRepository || !first || rows[0]?.prunable === true || first !== normalizedRepository) return new Set();
  const linked = new Set<string>();
  for (const entry of rows.slice(1)) {
    if (entry.prunable === true) continue;
    const entryPath = normalizePath(entry.path ?? null);
    if (entryPath && entryPath !== normalizedRepository) linked.add(entryPath);
  }
  return linked;
};

type RepositoryLookup = {
  status: 'pending' | 'success' | 'failed';
  generation: number;
  linked?: ReadonlySet<string> | undefined;
  confirmed: Map<string, NestedSessionAssociation>;
};

export class NestedSessionAssociationDiscovery {
  private readonly repositories = new Map<string, RepositoryLookup>();
  private generation = 0;

  constructor(
    private readonly list: NestedWorktreeListing,
    private readonly onchange: () => void,
  ) { }

  reconcile(candidates: readonly NestedSessionCandidate[], projects: readonly ProjectLike[]): void {
    const byRepository = new Map<string, NestedSessionCandidate[]>();
    for (const candidate of candidates) {
      const entries = byRepository.get(candidate.repository) ?? [];
      entries.push(candidate);
      byRepository.set(candidate.repository, entries);
    }
    for (const repository of [...this.repositories.keys()]) {
      if (!byRepository.has(repository)) this.repositories.delete(repository);
    }
    let changed = false;
    for (const [repository, entries] of byRepository) {
      const owner = resolveNestedAssociationOwner(projects, repository);
      if (!owner) {
        if (this.repositories.delete(repository)) changed = true;
        continue;
      }
      const current = this.repositories.get(repository);
      const needsRead = !current
        || current.status === 'failed'
        || (current.status === 'success' && entries.some((entry) => (
          !current.confirmed.has(entry.id) && !holdsNestedCheckout(current.linked, entry.directory)
        )));
      if (needsRead) {
        this.start(repository, entries, owner);
        changed = true;
        continue;
      }
      if (current.status === 'success' && current.linked) {
        for (const entry of entries) {
          if (!current.confirmed.has(entry.id) && holdsNestedCheckout(current.linked, entry.directory)) {
            current.confirmed.set(entry.id, {
              projectId: owner.projectId,
              projectRoot: owner.projectRoot,
              directory: entry.directory,
            });
            changed = true;
          }
        }
      }
    }
    if (changed) this.onchange();
  }

  invalidate(repositories: ReadonlySet<string>, candidates: readonly NestedSessionCandidate[], projects: readonly ProjectLike[]): void {
    let changed = false;
    for (const repository of repositories) {
      const entries = candidates.filter((candidate) => candidate.repository === repository);
      const owner = resolveNestedAssociationOwner(projects, repository);
      if (entries.length && owner) {
        this.start(repository, entries, owner);
        changed = true;
      } else if (this.repositories.delete(repository)) {
        changed = true;
      }
    }
    if (changed) this.onchange();
  }

  associations(candidates: readonly NestedSessionCandidate[], projects: readonly ProjectLike[]): ReadonlyMap<string, NestedSessionAssociation> {
    const result = new Map<string, NestedSessionAssociation>();
    for (const candidate of candidates) {
      const lookup = this.repositories.get(candidate.repository);
      const confirmed = lookup?.confirmed.get(candidate.id);
      if (!confirmed || confirmed.directory !== candidate.directory) continue;
      const owner = resolveNestedAssociationOwner(projects, candidate.repository);
      if (!owner || owner.projectId !== confirmed.projectId || owner.projectRoot !== confirmed.projectRoot) continue;
      result.set(candidate.id, confirmed);
    }
    return result;
  }

  dispose(): void {
    this.generation += 1;
    this.repositories.clear();
  }

  private start(
    repository: string,
    candidates: readonly NestedSessionCandidate[],
    owner: { projectId: string; projectRoot: string },
  ): void {
    const previous = this.repositories.get(repository);
    const generation = ++this.generation;
    const lookup: RepositoryLookup = {
      status: 'pending',
      generation,
      confirmed: new Map(previous?.confirmed ?? []),
    };
    this.repositories.set(repository, lookup);
    void this.list(repository).then((rows) => {
      if (this.repositories.get(repository) !== lookup || lookup.generation !== generation) return;
      const linked = listedLinkedWorktrees(repository, rows);
      lookup.status = 'success';
      lookup.linked = linked;
      for (const [id, association] of [...lookup.confirmed]) {
        if (!holdsNestedCheckout(linked, association.directory)) lookup.confirmed.delete(id);
      }
      for (const candidate of candidates) {
        if (!lookup.confirmed.has(candidate.id) && holdsNestedCheckout(linked, candidate.directory)) {
          lookup.confirmed.set(candidate.id, {
            projectId: owner.projectId,
            projectRoot: owner.projectRoot,
            directory: candidate.directory,
          });
        }
      }
      this.onchange();
    }, () => {
      if (this.repositories.get(repository) !== lookup || lookup.generation !== generation) return;
      lookup.status = 'failed';
      this.onchange();
    });
  }
}
