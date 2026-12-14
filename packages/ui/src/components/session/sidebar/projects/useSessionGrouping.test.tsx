import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Session } from '@ohpichamber/agent-contract';
import type { WorktreeMetadata } from '@/types/worktree';
import { I18nProvider } from '@/lib/i18n';
import { createSessionOwnershipIndex } from '../sessions/sessionOwnership';
import { buildSidebarSessionProjection } from '../list/sessionCollection';
import { useSessionGrouping } from './useSessionGrouping';
import type { SessionNode } from '../types';
import { registerWorkspaceDirectory } from '@/stores/globalSessions';
import { resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';

/** A contract session in the fixture's `/workspace` (or `directory`) workspace. */
const session = (sessionId: string, parentSessionId?: string, overrides: Partial<Session> = {}, directory = '/workspace'): Session => {
  const workspaceId = `ws_${sessionId}`;
  registerWorkspaceDirectory(workspaceId, directory);
  return {
    sessionId,
    projectId: 'project',
    workspaceId,
    displayPath: directory,
    parentSessionId,
    rootSessionId: parentSessionId ?? sessionId,
    createdAt: 1,
    updatedAt: 1,
    epoch: 'epoch_1',
    headSequence: '0',
    runtimeStatus: 'idle',
    activeRunId: null,
    mode: { kind: 'main' },
    metadata: null,
    metadataRevision: '0',
    archiveRevision: '0',
    ...overrides,
  };
};
type GroupingCapture = { buildGroupedSessions?: ReturnType<typeof useSessionGrouping>['buildGroupedSessions'] };
type BuildCapture = { build?: ReturnType<typeof useSessionGrouping>['buildGroupedSessions'] };
const collectIds = (nodes: SessionNode[]): string[] => {
  const ids: string[] = [];
  const visit = (items: SessionNode[]): void => {
    for (const node of items) {
      ids.push(node.session.sessionId);
      visit(node.children);
    }
  };
  visit(nodes);
  return ids;
};

const groupingFixture = (
  activeSessions: readonly Session[],
  sessionOrderRanks: ReadonlyMap<string, number> = new Map(),
  archivedSessions: readonly Session[] = [],
) => {
  const projection = buildSidebarSessionProjection({
    globalActiveSessions: [...activeSessions],
    liveSessions: [],
    knownDirectories: new Set(['/workspace']),
    pinnedSessionIds: new Set(),
    sessionOrderRanks,
  });
  const sessionById = new Map([
    ...projection.sessionById,
    ...archivedSessions.map((entry) => [entry.sessionId, entry] as const),
  ]);
  const childrenMap = new Map(
    [...projection.childrenMap].map(([parentId, children]) => [parentId, [...children]]),
  );
  for (const archived of archivedSessions) {
    if (!archived.parentSessionId) continue;
    const children = childrenMap.get(archived.parentSessionId) ?? [];
    children.push(archived);
    childrenMap.set(archived.parentSessionId, children);
  }
  const nestedSessionIds = new Set(
    [...childrenMap]
      .filter(([parentId]) => sessionById.has(parentId))
      .flatMap(([, children]) => children.map((child) => child.sessionId)),
  );
  return {
    orderedProjectSessions: projection.projectSessions,
    authority: { sessionById, childrenMap, nestedSessionIds },
  };
};

describe('useSessionGrouping malformed hierarchy fallbacks', () => {
  test('keeps the grouping builder stable when an unrelated git branch changes', async () => {
    const dom = new Window({ url: 'http://localhost' });
    const originals = new Map<string, PropertyDescriptor | undefined>();
    const globals = {
      window: dom,
      document: dom.document,
      navigator: dom.navigator,
      Node: dom.Node,
      Element: dom.Element,
      HTMLElement: dom.HTMLElement,
      Event: dom.Event,
      MutationObserver: dom.MutationObserver,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [name, value] of Object.entries(globals)) {
      originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    }

    const container = document.createElement('div');
    document.body.append(container);
    const { createRoot } = await import('react-dom/client');
    const root = createRoot(container);
    const captured = React.createRef<ReturnType<typeof useSessionGrouping>['buildGroupedSessions']>();
    const worktreeMetadata = new Map();
    const pinnedSessionIds = new Set<string>();
    const sessionOrderRanks = new Map<string, number>();
    const Harness = ({ gitBranches }: { gitBranches: Map<string, string | null> }) => {
      captured.current = useSessionGrouping({
        homeDirectory: null,
        worktreeMetadata,
        pinnedSessionIds,
        sessionOrderRanks,
        gitBranches,
        ...groupingFixture([]).authority,
      }).buildGroupedSessions;
      return null;
    };

    try {
      await act(async () => root.render(<I18nProvider><Harness gitBranches={new Map()} /></I18nProvider>));
      const initialBuilder = captured.current;
      if (!initialBuilder) throw new Error('grouping callback was not mounted');

      await act(async () => root.render(
        <I18nProvider><Harness gitBranches={new Map([['/unrelated', 'main']])} /></I18nProvider>,
      ));
      expect(captured.current).toBe(initialBuilder);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      for (const [name, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
      }
    }
  });

  test('renders a deterministic cycle/orphan fallback tree without duplicate sessions', async () => {
    const sessions = [session('a', 'b'), session('b', 'a'), session('orphan', 'missing')];
    const state: GroupingCapture = {};
    const Harness = () => {
      state.buildGroupedSessions = useSessionGrouping({
        homeDirectory: null,
        worktreeMetadata: new Map(),
        pinnedSessionIds: new Set(),
        sessionOrderRanks: new Map(),
        gitBranches: new Map(),
        ...groupingFixture(sessions).authority,
      }).buildGroupedSessions;
      return null;
    };

    renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Harness)));
    const buildGroupedSessions = state.buildGroupedSessions;
    if (!buildGroupedSessions) throw new Error('grouping callback was not mounted');

    const groups = buildGroupedSessions(
      sessions,
      '/workspace',
      [],
      null,
      false,
    );
    const rootGroup = groups.find((group) => group.isMain);
    const ids = collectIds(rootGroup?.sessions ?? []);

    expect(ids).toEqual(['orphan', 'a', 'b']);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('hiding subagent sessions removes orphan subagent roots but keeps top-level roots', () => {
    const sessions = [session('root'), session('orphan-sub', 'gone-parent')];
    const build = (showSubagentSessions: boolean) => {
      const state: GroupingCapture = {};
      const Harness = () => {
        state.buildGroupedSessions = useSessionGrouping({
          homeDirectory: null,
          worktreeMetadata: new Map(),
          pinnedSessionIds: new Set(),
          sessionOrderRanks: new Map(),
          gitBranches: new Map(),
          showSubagentSessions,
          ...groupingFixture(sessions).authority,
        }).buildGroupedSessions;
        return null;
      };
      renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Harness)));
      if (!state.buildGroupedSessions) throw new Error('grouping callback was not mounted');
      return state.buildGroupedSessions(sessions, '/workspace', [], null, false);
    };
    const shown = build(true);
    expect(shown.find((group) => group.isMain)?.sessions.map((node) => node.session.sessionId).sort()).toEqual(['orphan-sub', 'root']);
    const hidden = build(false);
    expect(hidden.find((group) => group.isMain)?.sessions.map((node) => node.session.sessionId)).toEqual(['root']);
  });

  test('detached HEAD during rebase keeps a worktree name and never becomes a branch', () => {
    const path = '/workspace/.wt/topic';
    const worktree: WorktreeMetadata = {
      source: 'sdk', name: 'topic', path, projectDirectory: '/workspace', branch: '', label: 'topic',
    };
    const state: GroupingCapture = {};
    const Harness = () => {
      state.buildGroupedSessions = useSessionGrouping({
        homeDirectory: null,
        worktreeMetadata: new Map(),
        pinnedSessionIds: new Set(),
        sessionOrderRanks: new Map(),
        gitBranches: new Map([[path, ' HEAD ']]),
        ...groupingFixture([]).authority,
      }).buildGroupedSessions;
      return null;
    };
    renderToStaticMarkup(<I18nProvider><Harness /></I18nProvider>);
    const groups = state.buildGroupedSessions?.([], '/workspace', [worktree], null, true);
    expect(groups?.find((entry) => entry.worktree)).toMatchObject({ label: 'topic', branch: null });
  });

  test('worktrees follow their latest activity', () => {
    const worktree = (name: string): WorktreeMetadata => ({
      source: 'sdk', name, path: `/workspace/.wt/${name}`, projectDirectory: '/workspace', branch: name, label: name,
    });
    const busy = session('busy', undefined, { updatedAt: 99 }, '/workspace/.wt/zeta');
    const worktreeOrder = () => {
      const state: BuildCapture = {};
      const Harness = () => {
        state.build = useSessionGrouping({
          homeDirectory: null,
          worktreeMetadata: new Map(),
          pinnedSessionIds: new Set(),
          sessionOrderRanks: new Map(),
          gitBranches: new Map(),
          ...groupingFixture([busy]).authority,
        }).buildGroupedSessions;
        return null;
      };
      renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Harness)));
      if (!state.build) throw new Error('grouping callback was not mounted');
      return state.build([busy], '/workspace', [worktree('zeta'), worktree('alpha')], null, true)
        .filter((group) => group.worktree)
        .map((group) => group.label);
    };

    expect(worktreeOrder()).toEqual(['zeta', 'alpha']);
  });

  test('groups a session inside a worktree sub-folder under that worktree', () => {
    const alpha: WorktreeMetadata = {
      source: 'sdk', name: 'alpha', path: '/workspace/.wt/alpha', projectDirectory: '/workspace', branch: 'alpha', label: 'alpha',
    };
    const inSubfolder = session('sub', undefined, { updatedAt: 1 }, '/workspace/.wt/alpha/ai');
    const state: GroupingCapture = {};
    const Harness = () => {
      state.buildGroupedSessions = useSessionGrouping({
        homeDirectory: null,
        worktreeMetadata: new Map(),
        pinnedSessionIds: new Set(),
        sessionOrderRanks: new Map(),
        gitBranches: new Map(),
        ...groupingFixture([inSubfolder]).authority,
      }).buildGroupedSessions;
      return null;
    };
    renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Harness)));
    if (!state.buildGroupedSessions) throw new Error('grouping callback was not mounted');

    const groups = state.buildGroupedSessions([inSubfolder], '/workspace', [alpha], null, true);
    const worktreeGroup = groups.find((group) => group.worktree);

    expect(worktreeGroup?.directory).toBe('/workspace/.wt/alpha');
    expect(collectIds(worktreeGroup?.sessions ?? [])).toEqual(['sub']);
    expect(collectIds(groups.find((group) => group.isMain)?.sessions ?? [])).toEqual([]);
  });

  test('keeps active unknown-directory sessions in their resolved project root group', () => {
    const state: GroupingCapture = {};
    const restored = session('restored', undefined, {}, '/deleted/worktree');
    const ownership = createSessionOwnershipIndex(
      [restored],
      [{ id: 'configured-workspace', normalizedPath: '/workspace' }],
      new Map(),
      [],
    );
    const Harness = () => {
      state.buildGroupedSessions = useSessionGrouping({
        homeDirectory: null,
        worktreeMetadata: new Map(),
        pinnedSessionIds: new Set(),
        sessionOrderRanks: new Map(),
        gitBranches: new Map(),
        sessionOwners: ownership.bySessionId,
        ...groupingFixture([restored]).authority,
      }).buildGroupedSessions;
      return null;
    };

    renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Harness)));
    const buildGroupedSessions = state.buildGroupedSessions;
    if (!buildGroupedSessions) throw new Error('grouping callback was not mounted');

    const groups = buildGroupedSessions([restored], '/workspace', [], null, false);

    expect(groups.find((group) => group.isMain)?.sessions.map((node) => node.session.sessionId)).toEqual(['restored']);
    expect(groups.some((group) => group.isArchivedBucket)).toBe(false);
  });

  test('shows subsessions only nested under an active parent, never in the archive or as rows of their own', () => {
    const archived = (value: Session): Session => ({ ...value, archivedAt: 2 });
    const sessions = [
      session('active-parent'),
      session('active-child', 'active-parent'),
      archived(session('archived-child-of-active', 'active-parent')),
      archived(session('archived-parent')),
      archived(session('archived-child', 'archived-parent')),
      session('live-child-of-archived', 'archived-parent'),
      session('child-of-unloaded', 'not-loaded'),
    ];
    const activeSessions = sessions.filter((entry) => entry.archivedAt === undefined);
    const archivedSessions = sessions.filter((entry) => entry.archivedAt !== undefined);
    const state: GroupingCapture = {};
    const Harness = () => {
      state.buildGroupedSessions = useSessionGrouping({
        homeDirectory: null,
        worktreeMetadata: new Map(),
        pinnedSessionIds: new Set(),
        sessionOrderRanks: new Map(),
        gitBranches: new Map(),
        ...groupingFixture(activeSessions, new Map(), archivedSessions).authority,
      }).buildGroupedSessions;
      return null;
    };
    renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Harness)));
    const buildGroupedSessions = state.buildGroupedSessions;
    if (!buildGroupedSessions) throw new Error('grouping callback was not mounted');

    const groups = buildGroupedSessions(
      sessions,
      '/workspace',
      [],
      null,
      false,
    );

    const rootGroup = groups.find((group) => group.isMain);
    const archiveGroup = groups.find((group) => group.isArchivedBucket);
    expect(rootGroup?.sessions.map((node) => node.session.sessionId)).toEqual(['active-parent', 'child-of-unloaded']);
    expect(collectIds(rootGroup?.sessions ?? [])).toEqual(['active-parent', 'active-child', 'child-of-unloaded']);
    expect(collectIds(archiveGroup?.sessions ?? [])).toEqual(['archived-parent']);
  });

  test('nests a lifecycle-ordered cross-project subtree under its parent and leaves the child worktree empty', () => {
    const parent = session('parent');
    const older = session('older', 'parent', {}, '/workspace/.wt/child');
    const newer = session('newer', 'parent', {}, '/workspace/.wt/child');
    const grandchild = session('grandchild', 'newer', { rootSessionId: 'parent' }, '/workspace/.wt/grandchild');
    const all = [parent, older, grandchild, newer];
    const ranks = new Map([['newer', 3], ['older', 2]]);
    const fixture = groupingFixture(all, ranks);
    const childWorktree: WorktreeMetadata = {
      source: 'sdk', name: 'child', path: '/workspace/.wt/child', projectDirectory: '/workspace', branch: 'child', label: 'child',
    };
    const grandchildWorktree: WorktreeMetadata = {
      source: 'sdk', name: 'grandchild', path: '/workspace/.wt/grandchild', projectDirectory: '/workspace', branch: 'grandchild', label: 'grandchild',
    };
    const state: BuildCapture = {};
    const Harness = () => {
      state.build = useSessionGrouping({
        homeDirectory: null,
        worktreeMetadata: new Map(),
        pinnedSessionIds: new Set(),
        sessionOrderRanks: ranks,
        gitBranches: new Map(),
        ...fixture.authority,
      }).buildGroupedSessions;
      return null;
    };
    renderToStaticMarkup(<I18nProvider><Harness /></I18nProvider>);
    if (!state.build) throw new Error('grouping callback was not mounted');

    const parentGroups = state.build(fixture.orderedProjectSessions.filter((entry) => entry.sessionId === 'parent'), '/workspace', [childWorktree, grandchildWorktree], null, true);
    const parentNode = parentGroups.find((group) => group.isMain)?.sessions[0];
    const childGroups = state.build(fixture.orderedProjectSessions.filter((entry) => entry.sessionId !== 'parent'), '/workspace/.wt/child', [], null, true);

    expect(parentNode?.children.map((node) => node.session.sessionId)).toEqual(['newer', 'older']);
    expect(parentNode?.children[0]?.children.map((node) => node.session.sessionId)).toEqual(['grandchild']);
    expect(resolveGlobalSessionDirectory(parentNode!.children[0]!.session)).toBe('/workspace/.wt/child');
    expect(parentNode?.children[0]?.worktree?.path).toBe('/workspace/.wt/child');
    expect(parentNode?.children[0]?.children[0]?.worktree?.path).toBe('/workspace/.wt/grandchild');
    expect(childGroups.find((group) => group.isMain)?.sessions).toEqual([]);
  });

  test('promotes a child only until its active or archived parent becomes known', () => {
    const child = session('child', 'parent');
    const activeParent = session('parent');
    const archivedParent = { ...activeParent, archivedAt: 2 };
    const renderRoots = (known: readonly Session[]) => {
      const state: BuildCapture = {};
      const Harness = () => {
        state.build = useSessionGrouping({
          homeDirectory: null,
          worktreeMetadata: new Map(),
          pinnedSessionIds: new Set(),
          sessionOrderRanks: new Map(),
          gitBranches: new Map(),
          ...groupingFixture(
            known.filter((entry) => entry.archivedAt === undefined),
            new Map(),
            known.filter((entry) => entry.archivedAt !== undefined),
          ).authority,
        }).buildGroupedSessions;
        return null;
      };
      renderToStaticMarkup(<I18nProvider><Harness /></I18nProvider>);
      return state.build?.([child], '/workspace', [], null, false)
        .find((group) => group.isMain)?.sessions.map((node) => node.session.sessionId);
    };

    expect(renderRoots([child])).toEqual(['child']);
    expect(renderRoots([activeParent, child])).toEqual([]);
    expect(renderRoots([archivedParent, child])).toEqual([]);
  });

  test('hides an active grandchild below an archived intermediate known only globally', () => {
    const root = session('root');
    const intermediate = session('archived-intermediate', 'root', { archivedAt: 2, archiveRevision: '1' }, '/workspace/.wt/archived');
    const grandchild = session('grandchild', 'archived-intermediate', { rootSessionId: 'root' }, '/workspace/.wt/active');
    const fixture = groupingFixture([root, grandchild], new Map(), [intermediate]);
    const activeWorktree: WorktreeMetadata = {
      source: 'sdk', name: 'active', path: '/workspace/.wt/active', projectDirectory: '/workspace', branch: 'active', label: 'active',
    };
    const state: BuildCapture = {};
    const Harness = () => {
      state.build = useSessionGrouping({
        homeDirectory: null,
        worktreeMetadata: new Map(),
        pinnedSessionIds: new Set(),
        sessionOrderRanks: new Map(),
        gitBranches: new Map(),
        ...fixture.authority,
      }).buildGroupedSessions;
      return null;
    };
    renderToStaticMarkup(<I18nProvider><Harness /></I18nProvider>);
    if (!state.build) throw new Error('grouping callback was not mounted');

    const rootNode = state.build([root], '/workspace', [activeWorktree], null, true)
      .find((group) => group.isMain)?.sessions[0];
    const grandchildGroups = state.build([grandchild], '/workspace', [activeWorktree], null, true);

    expect(rootNode?.children).toEqual([]);
    expect(grandchildGroups.find((group) => group.isMain)?.sessions).toEqual([]);
    expect(grandchildGroups.find((group) => group.worktree)?.sessions).toEqual([]);
  });
});
