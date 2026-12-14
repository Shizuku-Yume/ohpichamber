import type { spawn as nodeSpawn } from 'node:child_process';
import type nodeFsPromises from 'node:fs/promises';
import type nodeOs from 'node:os';
import type nodePath from 'node:path';

import type { EnvironmentRuntime } from '../environment/runtime.js';
import type { createNetworkOperations } from '../git/network-operations.js';
import { createRealpathCache } from '../path-realpath-cache.js';
import { isString } from '../shared/guards.js';
import type { Request } from '../shared/http-contracts.js';
import { canonicalDirectoryPath } from './canonical-path.js';
import { isPathWithinRoot } from './workspace-target.js';

interface DirectoryNormalizer {
  (value: string): string;
  <Value>(value: Value): Value | string;
}

export interface FsRouteDependencies {
  os: Pick<typeof nodeOs, 'homedir'>;
  path: typeof nodePath;
  fsPromises: typeof nodeFsPromises;
  spawn: typeof nodeSpawn;
  platform?: NodeJS.Platform;
  crypto: Pick<Crypto, 'randomUUID'>;
  normalizeDirectoryPath: DirectoryNormalizer;
  resolveProjectDirectory: (req: Request) => Promise<{
    directory: string | null;
    requestedDirectory?: string | null;
    error?: string | null;
  }>;
  buildAugmentedPath: () => string;
  resolveGitBinaryForSpawn: () => string;
  resolveRipgrepBinary?: () => Promise<string | null>;
  ohpichamberUserConfigRoot: string;
  managedChatsRoot?: string;
  cloneRepository?: ReturnType<typeof createNetworkOperations>['cloneRepository'];
  environmentRuntime?: EnvironmentRuntime | null;
  projectRealpath?: (value: string) => Promise<string>;
}

interface WorkspacePathOptions {
  targetPath: unknown;
  baseDirectory?: string | null;
  path: typeof nodePath;
  os: FsRouteDependencies['os'];
  normalizeDirectoryPath: FsRouteDependencies['normalizeDirectoryPath'];
}

type WorkspacePathResult = { ok: true; base: string; resolved: string } | { ok: false; error: string };

interface WorkspaceContextOptions extends Omit<WorkspacePathOptions, 'baseDirectory'> {
  req: Request;
  resolveProjectDirectory: FsRouteDependencies['resolveProjectDirectory'];
  fsPromises: typeof nodeFsPromises;
  managedRoots: string[];
  chatsRoots: string[];
}

const resolveWorkspacePath = ({ targetPath, baseDirectory, path, os, normalizeDirectoryPath, managedRoots }: WorkspacePathOptions & { managedRoots: string[] }): WorkspacePathResult => {
  const normalized = normalizeDirectoryPath(targetPath);
  if (!normalized || !isString(normalized)) {
    return { ok: false, error: 'Path is required' };
  }

  const resolved = path.resolve(normalized);
  const resolvedBase = path.resolve(baseDirectory || os.homedir());

  if (isPathWithinRoot(resolved, resolvedBase, path, os)) {
    return { ok: true, base: resolvedBase, resolved };
  }

  for (const root of managedRoots) {
    if (isPathWithinRoot(resolved, root, path, os)) {
      return { ok: true, base: path.resolve(root), resolved };
    }
  }

  return { ok: false, error: 'Path is outside of active workspace' };
};

const resolveWorkspacePathFromWorktrees = async ({ targetPath, baseDirectory, path, os, normalizeDirectoryPath }: WorkspacePathOptions): Promise<WorkspacePathResult> => {
  const normalized = normalizeDirectoryPath(targetPath);
  if (!normalized || !isString(normalized)) {
    return { ok: false, error: 'Path is required' };
  }

  const resolved = path.resolve(normalized);
  const resolvedBase = path.resolve(baseDirectory || os.homedir());

  try {
    const { getWorktrees } = await import('../git/worktree-observation.js');
    const worktrees = await getWorktrees(resolvedBase);

    for (const worktree of worktrees) {
      const candidatePath = worktree.path;
      const candidate = normalizeDirectoryPath(candidatePath);
      if (!candidate) {
        continue;
      }
      const candidateResolved = path.resolve(candidate);
      if (isPathWithinRoot(resolved, candidateResolved, path, os)) {
        return { ok: true, base: candidateResolved, resolved };
      }
    }
  } catch (error) {
    console.warn('Failed to resolve worktree roots:', error);
  }

  return { ok: false, error: 'Path is outside of active workspace' };
};

const resolveChatsPathWithoutProject = async ({ targetPath, chatsRoots, path, os, fsPromises, normalizeDirectoryPath }: Omit<WorkspaceContextOptions, 'req' | 'resolveProjectDirectory' | 'managedRoots'>): Promise<WorkspacePathResult | null> => {
  const resolveIn = (baseDirectory: string) => resolveWorkspacePath({ targetPath, baseDirectory, path, os, normalizeDirectoryPath, managedRoots: [] });
  for (const root of chatsRoots) {
    const lexical = resolveIn(root);
    if (lexical.ok) return lexical;
    if (lexical.error !== 'Path is outside of active workspace') return null;
  }
  for (const root of chatsRoots) {
    try {
      const canonical = resolveIn(await canonicalDirectoryPath(root, fsPromises, path));
      if (canonical.ok) return canonical;
    } catch (error) {
      console.warn('Failed to resolve chats root:', error);
    }
  }
  return null;
};

const resolveWorkspacePathFromContext = async ({
  req,
  targetPath,
  resolveProjectDirectory,
  path,
  os,
  fsPromises,
  normalizeDirectoryPath,
  managedRoots,
  chatsRoots,
}: WorkspaceContextOptions): Promise<WorkspacePathResult> => {
  const resolvedProject = await resolveProjectDirectory(req);
  if (!resolvedProject.directory) {
    const chatsPath = await resolveChatsPathWithoutProject({ targetPath, chatsRoots, path, os, fsPromises, normalizeDirectoryPath });
    return chatsPath ?? { ok: false, error: resolvedProject.error || 'Active workspace is required' };
  }

  const resolved = resolveWorkspacePath({
    targetPath,
    baseDirectory: resolvedProject.directory,
    path,
    os,
    normalizeDirectoryPath,
    managedRoots,
  });
  if (resolved.ok || resolved.error !== 'Path is outside of active workspace') {
    return resolved;
  }

  const requestedBase = resolvedProject.requestedDirectory;
  if (requestedBase && requestedBase !== resolvedProject.directory) {
    const lexical = resolveWorkspacePath({
      targetPath,
      baseDirectory: requestedBase,
      path,
      os,
      normalizeDirectoryPath,
      managedRoots,
    });
    if (lexical.ok) {
      return lexical;
    }
  }

  let resolutionError: unknown;
  for (const root of managedRoots) {
    try {
      const canonicalRoot = await canonicalDirectoryPath(root, fsPromises, path);
      const normalizedTarget = normalizeDirectoryPath(targetPath);
      if (!isString(normalizedTarget)) return { ok: false, error: 'Path is required' };
      const resolvedPath = path.resolve(normalizedTarget);
      if (isPathWithinRoot(resolvedPath, canonicalRoot, path, os)) {
        return { ok: true, base: canonicalRoot, resolved: resolvedPath };
      }
    } catch (error) {
      resolutionError ??= error;
    }
  }
  const worktree = await resolveWorkspacePathFromWorktrees({
    targetPath,
    baseDirectory: resolvedProject.directory,
    path,
    os,
    normalizeDirectoryPath,
  });
  if (worktree.ok) return worktree;
  if (resolutionError) throw resolutionError;
  return worktree;
};

const resolveReadPathFromContext = async ({ req, targetPath, resolveProjectDirectory, path, os, fsPromises, normalizeDirectoryPath, managedRoots, chatsRoots }: WorkspaceContextOptions): Promise<WorkspacePathResult> => {
  const normalizeReadPath: DirectoryNormalizer = <Value>(value: Value) => (
    value === targetPath && isString(value) && path.isAbsolute(value)
      ? value
      : normalizeDirectoryPath(value)
  );
  if (req.query?.allowOutsideWorkspace === 'true') {
    const normalized = normalizeReadPath(targetPath);
    if (!normalized || !isString(normalized)) {
      return { ok: false, error: 'Path is required' };
    }
    const resolved = path.resolve(normalized);
    return { ok: true, base: path.dirname(resolved), resolved };
  }

  return resolveWorkspacePathFromContext({
    req,
    targetPath,
    resolveProjectDirectory,
    path,
    os,
    fsPromises,
    normalizeDirectoryPath: normalizeReadPath,
    managedRoots,
    chatsRoots,
  });
};

export const createFsRouteContext = (dependencies: FsRouteDependencies) => {
  const { fsPromises, os, path, normalizeDirectoryPath, resolveProjectDirectory, managedChatsRoot, ohpichamberUserConfigRoot } = dependencies;
  const chatsRoot = managedChatsRoot && managedChatsRoot.trim()
    ? path.resolve(managedChatsRoot.trim())
    : path.join(ohpichamberUserConfigRoot, 'chats');

  const managedRoots = [path.resolve(ohpichamberUserConfigRoot), chatsRoot];

  const chatsRoots = [...new Set([chatsRoot, path.join(ohpichamberUserConfigRoot, 'chats')])];

  const realpathCache = createRealpathCache({
    realpath: fsPromises.realpath.bind(fsPromises),
  });
  const paths = { fsPromises, os, path, normalizeDirectoryPath, resolveProjectDirectory, managedRoots, chatsRoots };

  return {
    dependencies,
    chatsRoot,
    chatsRoots,
    managedRoots,
    realpathCache,
    resolveWorkspaceTarget: (req: Request, targetPath: string) => resolveWorkspacePathFromContext({ ...paths, req, targetPath }),
    resolveReadTarget: (req: Request, targetPath: string | undefined) => resolveReadPathFromContext({ ...paths, req, targetPath }),
    resolvePreviewTarget: (baseDirectory: string, targetPath: string) => resolveWorkspacePath({
      targetPath, baseDirectory, path, os, normalizeDirectoryPath, managedRoots,
    }),
  };
};

export type FsRouteContext = ReturnType<typeof createFsRouteContext>;
