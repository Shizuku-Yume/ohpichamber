import { randomUUID } from 'node:crypto';
import { asNonEmptyString } from '../shared/guards.js';
import type { FolderChange, SessionFolder, StoredFolderSnapshot } from '../session-folders/contracts.js';
import type { ControlInput } from './contracts.js';
import { assertSingleScope } from './control-scopes.js';
import { OhPiChamberControlError } from './error.js';
import type { ControlScope, OhPiChamberControlDependencies } from './service-types.js';

type Dependencies = Pick<OhPiChamberControlDependencies,
  'sessionFoldersStore' | 'resolveSessionScope' | 'resolveWorkspaceScope' | 'listProjects' | 'chatRoots' | 'onSessionFoldersChanged'
>;
type Owner = ControlScope & { projectDirectory: string; hostProjectId: string };
type Destination = { id: string; name: string } | { name: string; id: null } | null;
type View = { scopeKey: string; folders: SessionFolder[]; snapshot: StoredFolderSnapshot | undefined };
type Target = { kind: 'session' | 'worktree'; memberId: string };

const deny = () => new OhPiChamberControlError('Sidebar operation is outside the calling project', 403);
const conflict = () => new OhPiChamberControlError('Sidebar placement changed; refresh folder.list and retry', 409);
const unavailable = () => new OhPiChamberControlError('Sidebar folders are not available', 503);
const normalize = (directory: string) => directory.replace(/\\/g, '/')
  .replace(/^([a-z]):/, (_, drive: string) => drive.toUpperCase() + ':')
  .replace(/([^:])\/+$/, '$1');

const requireOwner = (scope: ControlScope | null | undefined, expected?: Owner): Owner => {
  if (!scope?.hostProjectId || !scope.projectDirectory || scope.checkoutRemoved
    || (expected && (scope.hostProjectId !== expected.hostProjectId || scope.projectId !== expected.projectId
      || scope.projectDirectory !== expected.projectDirectory || scope.agentDirectory !== expected.agentDirectory
      || scope.agentDirectoryId !== expected.agentDirectoryId))) throw deny();
  return { ...scope, hostProjectId: scope.hostProjectId, projectDirectory: scope.projectDirectory };
};

const holding = (folders: SessionFolder[], memberId: string) =>
  folders.find((folder) => folder.sessionIds.includes(memberId)) ?? null;
const ref = (folder: SessionFolder | null) => folder ? { id: folder.id, name: folder.name } : null;

const requiredText = (value: ControlInput['folder'], field: string) => {
  const text = asNonEmptyString(value)?.trim();
  if (!text || text.length > 10_000) throw new OhPiChamberControlError(field + ' must be non-empty text of at most 10000 characters', 400);
  return text;
};

const resolveFolder = ({ folders, snapshot }: View, value: ControlInput['folder']): Destination => {
  if (value === null) return null;
  const name = requiredText(value, 'folder');
  const match = folders.find((folder) => folder.id === name);
  if (match) return ref(match);
  if (Object.hasOwn(snapshot?.deletedFolderIds ?? {}, name)
    || Object.values(snapshot?.foldersMap ?? {}).some((items) => items.some((item) => item.id === name))
    || /^(?:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}|folder_\d+_\w+)$/i.test(name)) {
    throw new OhPiChamberControlError('Folder not found in this project', 404);
  }
  const matches = folders.filter((folder) => folder.name.trim().toLowerCase() === name.toLowerCase());
  if (matches.length > 1) throw new OhPiChamberControlError('Multiple folders match that name; use the id from folder.list', 400);
  return matches[0] ? ref(matches[0]) : { id: null, name };
};

const createChange = (scopeKey: string, name: string, parentId: string | null) => ({
  type: 'create' as const,
  scopeKey,
  folder: { id: randomUUID(), name, parentId, createdAt: Date.now() },
});

export const createSessionFolderActions = ({
  sessionFoldersStore: store, resolveSessionScope, resolveWorkspaceScope, listProjects, chatRoots = [], onSessionFoldersChanged,
}: Dependencies) => {
  let pending = Promise.resolve();
  const serialize = <T>(run: () => Promise<T>): Promise<T> => {
    const next = pending.then(run);
    pending = next.then(() => undefined, () => undefined);
    return next;
  };

  const session = async (sessionId: string | null | undefined, expected?: Owner) => {
    if (!sessionId) throw deny();
    const actual = requireOwner(await resolveSessionScope(sessionId), expected);
    if (actual.rootSessionId !== sessionId || (actual.sessionId && actual.sessionId !== sessionId)) throw deny();
    return actual;
  };

  const authorizedCaller = async (id: string | null | undefined, bound?: ControlScope) => {
    const caller = await session(id, bound ? requireOwner(bound) : undefined);
    if (bound && (bound.rootSessionId !== id || bound.workspaceId !== caller.workspaceId || bound.cwd !== caller.cwd)) throw deny();
    return caller;
  };

  const target = (owner: Owner, sessionId?: string): Target => {
    const project = normalize(owner.projectDirectory);
    const directory = normalize(owner.cwd);
    if (directory !== project && !chatRoots.some((root) => normalize(root) === project)) {
      return { kind: 'worktree', memberId: 'worktree:' + directory };
    }
    if (!sessionId || sessionId.startsWith('worktree:')) throw new OhPiChamberControlError('A root session is required outside a worktree', 400);
    return { kind: 'session', memberId: sessionId };
  };

  const view = async (owner: Owner): Promise<View> => {
    if (!store) throw unavailable();
    const scopeKey = normalize(owner.projectDirectory);
    const state = await store.get();
    if (state?.errors[scopeKey]) throw new OhPiChamberControlError('Cannot read this project’s sidebar folders', 503);
    return { scopeKey, snapshot: state?.snapshot, folders: state?.snapshot.foldersMap[scopeKey] ?? [] };
  };

  const commit = async (scopeKey: string, changes: FolderChange[]) => {
    if (!store) throw unavailable();
    const { snapshot } = await store.applyChanges(changes);
    if (snapshot.updatedAt !== undefined) onSessionFoldersChanged?.(snapshot.updatedAt);
    return snapshot.foldersMap[scopeKey] ?? [];
  };

  const create = async ({ scopeKey, folders }: View, input: ControlInput) => {
    const name = requiredText(input.name, 'name');
    const parentId = input.parentId == null ? null : requiredText(input.parentId, 'parentId');
    if (parentId && !folders.some((folder) => folder.id === parentId)) {
      throw new OhPiChamberControlError('Parent folder not found in this project', 404);
    }
    const existing = folders.find((folder) => (folder.parentId ?? null) === parentId && folder.name.trim().toLowerCase() === name.toLowerCase());
    if (existing) return { folder: { ...ref(existing), parentId }, created: false };
    const change = createChange(scopeKey, name, parentId);
    const written = await commit(scopeKey, [change]);
    const saved = written.find((folder) => folder.id === change.folder.id);
    if (!saved || (saved.parentId ?? null) !== parentId) throw conflict();
    return { folder: { ...ref(saved), parentId }, created: true };
  };

  const assign = async (current: View, member: Target, destination: Destination, previousId?: string | null) => {
    const { scopeKey, folders } = current;
    const { memberId } = member;
    const changes: FolderChange[] = [];
    const previous = holding(folders, memberId)?.id ?? null;
    if (previousId !== undefined && previous !== previousId) throw conflict();
    let folderId = destination?.id ?? null;
    if (folderId && !folders.some((folder) => folder.id === folderId)) throw conflict();
    if (destination && !folderId) {
      const change = createChange(scopeKey, destination.name, null);
      folderId = change.folder.id;
      changes.push(change);
    }
    const fields = { scopeKey, sessionIds: [memberId], from: { [memberId]: previous } };
    if (previous === folderId) return { folder: ref(holding(folders, memberId)), moved: false };
    changes.push(folderId ? { type: 'assign', folderId, ...fields } : { type: 'unassign', ...fields });
    const saved = holding(await commit(scopeKey, changes), memberId);
    if ((saved?.id ?? null) !== folderId) throw conflict();
    return { folder: ref(saved), moved: true };
  };

  const checkRequestedScope = (input: ControlInput, scope: Owner) => {
    assertSingleScope(input);
    if ((input.projectId !== undefined && input.projectId !== scope.projectId)
      || (input.workspaceId !== undefined && input.workspaceId !== scope.workspaceId)
      || (input.directory !== undefined && input.directory !== scope.cwd)) throw deny();
  };

  const requestedWorkspace = async (input: ControlInput, caller: Owner) => {
    const project = (await listProjects()).items.find((item) => item.projectId === caller.projectId);
    for (const id of project?.workspaceIds ?? []) {
      if (input.workspaceId !== undefined && input.workspaceId !== id) continue;
      const scope = await resolveWorkspaceScope(id);
      if (!scope || (input.directory !== undefined && scope.cwd !== input.directory)) continue;
      if (scope.workspaceId !== id) throw deny();
      return requireOwner(scope, caller);
    }
    throw deny();
  };

  const execute = (action: 'folder.list' | 'folder.create' | 'folder.move', input: ControlInput, callerId?: string | null, bound?: ControlScope) => serialize(async () => {
    const caller = await authorizedCaller(callerId, bound);
    const explicitId = input.sessionId === undefined ? undefined : requiredText(input.sessionId, 'sessionId');
    const directoryOnly = !explicitId && (input.directory !== undefined || input.workspaceId !== undefined);
    const scope = explicitId ? await session(explicitId, caller)
      : directoryOnly ? await requestedWorkspace(input, caller) : caller;
    checkRequestedScope(input, scope);
    const current = await view(scope);
    if (action === 'folder.create') return create(current, input);
    if (action === 'folder.list') {
      const member = target(caller, caller.rootSessionId);
      return {
        projectId: caller.projectId,
        currentFolder: ref(holding(current.folders, member.memberId)),
        folders: current.folders.map(({ id, name, parentId, sessionIds }) => ({ id, name, parentId: parentId ?? null, memberCount: sessionIds.length })),
      };
    }
    const member = target(scope, directoryOnly ? undefined : explicitId ?? caller.rootSessionId);
    const result = await assign(current, member, resolveFolder(current, input.folder));
    return { ...result, target: member.kind === 'session' ? { kind: member.kind, sessionId: member.memberId } : { kind: member.kind, workspaceId: scope.workspaceId } };
  });

  const prepare = async (input: ControlInput, callerId: string | null | undefined, operation: { create: ControlScope } | { move: string }, bound?: ControlScope) => {
    if (!store && input.folder !== undefined) throw unavailable();
    if (!store || (!callerId && input.folder === undefined)) return null;
    const caller = await authorizedCaller(callerId, bound);
    const moving = 'move' in operation;
    const source = moving ? await session(operation.move, caller) : requireOwner(operation.create, caller);
    checkRequestedScope(input, source);
    if (!moving && input.folder === null) return null;
    const sourceMember = moving ? target(source, operation.move) : target(caller, caller.rootSessionId);
    const current = await view(source);
    const previous = holding(current.folders, sourceMember.memberId);
    const inherited = previous ?? holding(current.folders, target(caller, caller.rootSessionId).memberId);
    const destination = input.folder === undefined ? ref(inherited) : resolveFolder(current, input.folder);
    if (!destination && !previous) return null;
    return async (sessionId: string) => serialize(async () => {
      try {
        if (callerId !== sessionId) await authorizedCaller(callerId, caller);
        const actual = await session(sessionId, caller);
        if (!moving && (actual.workspaceId !== source.workspaceId || actual.cwd !== source.cwd)) throw deny();
        const member = target(actual, sessionId);
        if (moving && (sessionId !== operation.move || member.kind !== 'worktree' || actual.cwd === source.cwd)) throw deny();
        if (!moving && member.kind === 'worktree' && input.folder === undefined) return {};
        const latest = await view(actual);
        const wanted = destination?.id === null ? resolveFolder(latest, destination.name) : destination;
        const result = await assign(latest, member, wanted, member.kind === 'session' || moving ? null : undefined);
        if (moving && sourceMember.kind === 'session' && previous) {
          await assign(await view(actual), sourceMember, null, previous.id);
        }
        return { folder: result.folder };
      } catch (error) {
        return { folderError: error instanceof OhPiChamberControlError ? error.message : 'The Host could not save the sidebar placement' };
      }
    });
  };

  return { execute, prepare };
};
