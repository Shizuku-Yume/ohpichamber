import { getWorkFolderOwnerKey } from './sessions/sessionFolderIdentity';
import { deriveSessionRowBulkSelectAll } from './sessions/sessionRowOrder';
import { describe, expect, test } from 'bun:test';
import type { Session } from '@ohpichamber/agent-contract';
import { registerWorkspaceDirectory } from '@/stores/globalSessions';
import type { SessionGroup, SessionNode } from './types';
import type { ProjectSection } from './projects/sessionProjectRender';
import { buildSessionSidebarRowModel, resolveSessionSidebarStickyHeader, runExpansionKey, type SessionSidebarActivityItem, type SessionSidebarRowModelArgs, type SessionSidebarTimelineEntry, type SessionSidebarWorkEntry } from './sessionSidebarRowModel';
import { searchResult } from './sidebarSearch.fixture';
import { buildMultiRunIndex } from '@/lib/multirun/runs';
import { withMultiRunMembership } from '@/lib/multirun/identity';
import { getPinnedSessionKey } from '@/lib/sessionPins';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { buildSidebarWorkIndex, buildWorktreeArchiveAnchors } from './works/sidebarWorks';
import { buildTimelineEntries } from './list/timelineEntries';
import { getSessionLifecycleOrderValue, orderSessionsByLifecycleScopes, resetSessionOrdering } from '@/sync/session-ordering';

const timelineItem = (id: string, overrides: Partial<SessionSidebarActivityItem> = {}): SessionSidebarActivityItem => ({
  node: { session: session(id), children: [], worktree: null },
  projectId: 'project-a',
  groupDirectory: '/repo',
  secondaryMeta: { projectLabel: 'repo', branchLabel: 'main' },
  ...overrides,
});

const sessionWorks = (items: SessionSidebarActivityItem[]): SessionSidebarWorkEntry[] => items.map((item) => ({ kind: 'session', item }));
const undatedTimeline = (entries: SessionSidebarWorkEntry[]): SessionSidebarTimelineEntry[] => entries.map((entry) => ({ ...entry, activity: { kind: 'lead' } }));

const pinnedIds = (...ids: string[]): Set<string> => new Set(
  ids.flatMap((id) => {
    const key = getPinnedSessionKey(getRuntimeKey(), '/repo', id);
    return key ? [key] : [];
  }),
);

// SAFETY: the row model only reads the supplied session identity, title, directory, parent, and lifecycle fields.
const session = (sessionId: string, parentSessionId?: string, overrides: Partial<Session> = {}): Session => {
  registerWorkspaceDirectory('workspace-a', '/repo');
  return {
    sessionId,
    projectId: 'project-a',
    workspaceId: 'workspace-a',
    displayPath: '/repo',
    rootSessionId: sessionId,
    createdAt: 1,
    updatedAt: 1,
    epoch: '1',
    headSequence: '0',
    runtimeStatus: 'idle',
    activeRunId: null,
    mode: { kind: 'main' as const },
    metadata: null,
    metadataRevision: '0',
    archiveRevision: '0',
    parentSessionId,
    ...overrides,
  };
};

const node = (id: string, children: SessionNode[] = []): SessionNode => ({ session: session(id), children, worktree: null });

const group = (sessions: SessionNode[], overrides: Partial<SessionGroup> = {}): SessionGroup => ({
  id: 'main',
  label: 'main',
  branch: null,
  description: null,
  isMain: true,
  worktree: null,
  directory: '/repo',
  folderScopeKey: '/repo',
  sessions,
  ...overrides,
});

const project = (groups: SessionGroup[]): ProjectSection => ({
  project: { id: 'project-a', normalizedPath: '/repo' },
  groups,
});

const args = (sections: ProjectSection[]): SessionSidebarRowModelArgs => ({
  mode: 'normal',
  sections,
  authoritativeSections: sections,
  chatGroup: null,
  foldersMap: {},
  collapsedProjects: new Set(),
  collapsedGroups: new Set(),
  collapsedFolders: new Set(),
  collapsedActivities: new Set(),
  expandedParents: new Set(),
  visibleCountByContainer: new Map(),
  pinnedSessionIds: new Set(),
  sessionOrderIndex: new Map(),
  groupStatusByKey: new Map(),
  sessionOwnerById: new Map(),
  folderAuthorityByOwner: new Map([['project-a', { scopeKeys: ['/repo'], complete: true }]]),
  activeProjectId: 'project-a',
  singleProjectMode: false,
  singleProjectId: null,
  showOnlyMainWorkspace: false,
  hideDirectoryControls: false,
});

describe('buildSessionSidebarRowModel', () => {
  test('children page independently, keeping the open branch outside the page and before the next root', () => {
    const children = Array.from({ length: 16 }, (_, index) => node(`c${index}`));
    const input = args([project([group([node('parent', children), node('next')])])]);
    const key = 'children:project:active:parent';
    input.expandedParents = new Set(['project:active:parent']);
    input.sessionOrderIndex = new Map([['parent', 0], ['next', 1]]);
    const page = (count?: number) => {
      input.visibleCountByContainer = count ? new Map([[key, count]]) : new Map();
      const model = buildSessionSidebarRowModel(input);
      const rows = model.rows.flatMap((row) => {
        if (row.kind === 'session') return [row.node.session.sessionId];
        return row.kind === 'show-control' && row.containerKey === key ? [`${row.more ? '+' : ''}${row.fewer ? '-' : ''}:${row.depth}`] : [];
      });
      const control = model.rows.find((row) => row.kind === 'show-control' && row.containerKey === key);
      return { rows, control: control?.kind === 'show-control' ? control : null };
    };
    const ids = (count: number) => children.slice(0, count).map((child) => child.session.sessionId);
    expect(page().rows).toEqual(['parent', ...ids(7), '+:1', 'next']);
    expect(page(14).rows).toEqual(['parent', ...ids(14), '+-:1', 'next']);
    expect(page(21).rows).toEqual(['parent', ...ids(16), '-:1', 'next']);
    input.openNestedSessionId = 'c11';
    const active = page();
    expect(active.rows).toEqual(['parent', ...ids(7), 'c11', '+:1', 'next']);
    expect(active.control?.hiddenNodes.map((entry) => entry.session.sessionId)).toEqual(ids(16).slice(7).filter((id) => id !== 'c11'));
    expect(active.control?.currentCount).toBe(7);
    children[12].children = [node('nested')];
    input.openNestedSessionId = 'nested';
    input.sessionBatchSize = 3;
    expect(page().rows).toEqual(['parent', ...ids(3), 'c12', '+:1', 'next']);
    input.expandedParents = new Set();
    expect(page().rows).toEqual(['parent', 'next']);
  });

  test('a session in work is in the top block and stays in its project group', () => {
    const working = node('working');
    const other = node('other');
    const input = args([project([group([working, other])])]);
    input.workEntries = sessionWorks([timelineItem('working')]);

    const model = buildSessionSidebarRowModel(input);
    const sessionRows = model.rows.flatMap((row) => (row.kind === 'session' ? [`${row.renderContext}:${row.node.session.sessionId}`] : []));

    expect(model.rows[0]).toMatchObject({ kind: 'activity-header', activityKey: 'work' });
    expect(sessionRows).toEqual(['mixed-compact:working', 'project:other', 'project:working']);
    expect(model.selectionEntries.filter((entry) => entry.id === 'working')).toHaveLength(2);
    expect(new Set(model.rows.map((row) => row.key)).size).toBe(model.rows.length);
  });

  test('detailed zone rows give the Tree view the two-line row', () => {
    const input = args([project([group([node('working')])])]);
    input.workEntries = sessionWorks([timelineItem('working')]);
    input.detailedZoneRows = true;

    const rows = buildSessionSidebarRowModel(input).rows;
    const zoneRow = rows.find((row) => row.kind === 'session');

    expect(zoneRow?.kind === 'session' && zoneRow.renderContext).toBe('timeline-mixed');
  });

  test('Pinned opens above In work and its sessions stay in their project', () => {
    const input = args([project([group([node('pinned'), node('working')])])]);
    input.pinnedItems = [timelineItem('pinned')];
    input.workEntries = sessionWorks([timelineItem('working')]);

    const rows = buildSessionSidebarRowModel(input).rows;
    const order = rows.flatMap((row) => (
      row.kind === 'activity-header' ? [row.activityKey]
        : row.kind === 'session' ? [`${row.renderContext}:${row.node.session.sessionId}`]
          : []
    ));

    expect(order).toEqual(['pinned', 'mixed-compact:pinned', 'work', 'mixed-compact:working', 'project:pinned', 'project:working']);
  });

  test('search lists a pinned conversation once as a flat result', () => {
    const input = args([project([group([node('ses_pinned'), node('ses_other')])])]);
    input.mode = 'search';
    input.pinnedItems = [timelineItem('ses_pinned')];
    input.contentSearchResults = [searchResult('ses_pinned')];
    const model = buildSessionSidebarRowModel(input);
    expect(model.searchMatchCount).toBe(1);
    expect(model.rows.filter((row) => row.kind === 'search-result').map((row) => row.result.sessionId)).toEqual(['ses_pinned']);
    expect(model.rows.some((row) => row.kind === 'activity-header' || row.kind === 'project-header')).toBe(false);
    expect(model.selectionEntries.map((entry) => entry.id)).toEqual(['ses_pinned']);
  });
  test('a session in work stays in its folder', () => {
    const input = args([project([group([node('in-folder'), node('top-level')])])]);
    input.foldersMap = { '/repo': [{ id: 'outer', name: 'Outer', createdAt: 1, sessionIds: ['in-folder'] }] };
    input.workEntries = sessionWorks([timelineItem('in-folder')]);

    const rows = buildSessionSidebarRowModel(input).rows.filter((row) => row.kind === 'folder-header' || row.kind === 'session');

    expect(rows.map((row) => (row.kind === 'session' ? `${row.renderContext}:${row.node.session.sessionId}` : row.displayName))).toEqual([
      'mixed-compact:in-folder', 'Outer', 'project:in-folder', 'project:top-level',
    ]);
  });

  test('search lists a work conversation once, outside the work block', () => {
    const input = args([project([group([node('ses_parent')])])]);
    input.mode = 'search';
    input.workEntries = sessionWorks([timelineItem('ses_parent')]);
    input.contentSearchResults = [searchResult('ses_parent')];
    const model = buildSessionSidebarRowModel(input);
    expect(model.searchMatchCount).toBe(1);
    expect(model.rows.filter((row) => row.kind === 'search-result').map((row) => row.result.sessionId)).toEqual(['ses_parent']);
    expect(model.selectionEntries.map((entry) => entry.id)).toEqual(['ses_parent']);
  });
  test('rows carry guide lines for an open worktree and session', () => {
    const parent = node('parent', [node('child')]);
    const worktree = group([parent, node('last')], { id: 'wt', label: 'wt', isMain: false, directory: '/wt' });
    const input = args([project([group([node('root')]), worktree])]);
    input.expandedParents = new Set(['project:active:parent']);
    input.sessionOrderIndex = new Map([['root', 0], ['parent', 1], ['last', 2]]);
    const guidesOf = () => buildSessionSidebarRowModel(input).rows.flatMap((row) => (
      row.kind === 'session' ? [`${row.node.session.sessionId}:${(row.treeGuides ?? []).map(({ level, end }) => `${level}${end ? '└' : '│'}`).join(' ')}`] : []
    ));

    expect(guidesOf()).toEqual(['root:', 'parent:1│', 'child:1│ 2└', 'last:1└']);
  });

  test('search results do not also list the matching conversation in its project', () => {
    const input = args([project([group([node('ses_parent', [node('ses_child')])])])]);
    input.mode = 'search';
    input.workEntries = sessionWorks([timelineItem('ses_parent')]);
    input.contentSearchResults = [searchResult('ses_child')];
    const model = buildSessionSidebarRowModel(input);
    expect(model.searchMatchCount).toBe(1);
    expect(model.rows.filter((row) => row.kind === 'search-result').map((row) => row.result.sessionId)).toEqual(['ses_child']);
    expect(model.rows.some((row) => row.kind === 'project-header')).toBe(false);
  });
  test('search counts each matching conversation returned by the search owner', () => {
    const input = args([]);
    input.mode = 'search';
    input.contentSearchResults = [searchResult('ses_a'), searchResult('ses_b')];
    expect(buildSessionSidebarRowModel(input).searchMatchCount).toBe(2);
  });
  test('in work sits under Chats and above the projects', () => {
    const working = node('working');
    const input = args([project([group([working, node('other')])])]);
    input.chatGroup = group([node('chat')], { id: 'chats', directory: '/chats', folderScopeKey: '/chats' });
    input.workEntries = sessionWorks([timelineItem('working')]);

    const headers = buildSessionSidebarRowModel(input).rows.flatMap((row) => (
      row.kind === 'activity-header' ? [row.activityKey] : row.kind === 'project-header' ? [row.section.project.id] : []
    ));

    expect(headers).toEqual(['chats', 'work', 'project-a']);
  });

  test('no block while nothing is in work', () => {
    const input = args([project([group([node('other')])])]);
    input.workEntries = sessionWorks([]);
    const headers = buildSessionSidebarRowModel(input).rows.flatMap((row) => (row.kind === 'activity-header' ? [row.activityKey] : []));
    expect(headers).not.toContain('work');
  });

  test('uses occurrence keys while retaining duplicate session IDs in logical order', () => {
    const repeated = node('same-session');
    const input = args([project([group([repeated])])]);
    input.workEntries = sessionWorks([{ node: repeated, projectId: 'project-a', groupDirectory: '/repo', secondaryMeta: null }]);

    const model = buildSessionSidebarRowModel(input);
    const entries = model.selectionEntries.filter((entry) => entry.id === 'same-session');

    expect(entries).toHaveLength(2);
    expect(entries[0]?.rowKey).not.toBe(entries[1]?.rowKey);
    expect(new Set(model.rows.map((row) => row.key)).size).toBe(model.rows.length);
  });

  test('flat search does not change persisted tree expansion state', () => {
    const input = args([project([group([node('parent', [node('child')])])])]);
    input.mode = 'search';
    input.contentSearchResults = [searchResult('child')];
    const model = buildSessionSidebarRowModel(input);
    expect(model.rows.filter((row) => row.kind === 'search-result').map((row) => row.result.sessionId)).toEqual(['child']);
    expect(model.selectionEntries.map((entry) => entry.id)).toEqual(['child']);
    expect(input.expandedParents.size).toBe(0);
  });
  test('enables folder drops only when the owner scope set is authoritative', () => {
    const main = group([node('session-a')]);
    const input = args([project([main])]);
    input.foldersMap = { '/repo': [{ id: 'folder-a', name: 'Folder', sessionIds: ['session-a'], createdAt: 1 }] };

    expect(buildSessionSidebarRowModel(input).folderDropTargets[0]?.enabled).toBe(true);

    input.folderAuthorityByOwner = new Map([['project-a', { scopeKeys: ['/repo'], complete: false }]]);
    expect(buildSessionSidebarRowModel(input).folderDropTargets[0]?.enabled).toBe(false);
  });

  test('keeps a 25,000-session group bounded until show-more is requested', () => {
    const sessions = Array.from({ length: 25_000 }, (_, index) => node(`session-${index}`));
    const model = buildSessionSidebarRowModel(args([project([group(sessions)])]));

    expect(model.rows.filter((row) => row.kind === 'session')).toHaveLength(7);
    expect(model.rows.some((row) => row.kind === 'show-control' && row.more)).toBe(true);
  });

  test('single-project flat mode reveals twenty at a time and resets without changing Chats', () => {
    const nodes = Array.from({ length: 45 }, (_, index) => node(`session-${index}`));
    const input = args([project([group(nodes)])]);
    input.singleProjectMode = true;
    input.singleProjectId = 'project-a';
    input.sessionBatchSize = 20;
    input.chatGroup = group(nodes, { id: 'managed-chats' });
    for (const count of [20, 40, 45]) {
      const model = buildSessionSidebarRowModel(input);
      expect(model.rows.filter((row) => row.kind === 'session' && row.projectId === 'project-a')).toHaveLength(count);
      expect(model.rows.filter((row) => row.kind === 'session' && row.projectId === null)).toHaveLength(3);
      const control = model.rows.find((row) => row.kind === 'show-control' && row.containerKey === 'project-a:main');
      if (!control || control.kind !== 'show-control') throw new Error('Missing reveal control');
      expect(control.increment).toBe(20);
      expect({ more: control.more, fewer: control.fewer }).toEqual({ more: count < 45, fewer: count > 20 });
      if (control.more) input.visibleCountByContainer = new Map([[control.containerKey, control.currentCount + control.increment]]);
      else input.visibleCountByContainer = new Map();
    }
    expect(buildSessionSidebarRowModel(input).rows.filter((row) => row.kind === 'session' && row.projectId === 'project-a')).toHaveLength(20);
  });

  test('Chats keep the tree slot', () => {
    const input = args([]);
    input.chatGroup = group(Array.from({ length: 5 }, (_, index) => node(`chat-${index}`)), { id: 'managed-chats' });
    const rows = buildSessionSidebarRowModel(input).rows;

    expect([...new Set(rows.flatMap((row) => (row.kind === 'session' ? [row.renderContext] : [])))]).toEqual(['tree-chat']);
    expect(rows.find((row) => row.kind === 'show-control')).toMatchObject({ flat: false });
  });

  test('Chats failure stays visible beside retained sessions', () => {
    const input = args([]);
    input.chatGroup = group([node('retained-chat')], { id: 'managed-chats' });
    input.groupStatusByKey = new Map([['activity:chats', { state: 'load-failed', directory: '/chats', canGrantAccess: false }]]);
    const rows = buildSessionSidebarRowModel(input).rows;
    expect(rows.some((row) => row.kind === 'session' && row.node.session.sessionId === 'retained-chat')).toBe(true);
    expect(rows.find((row) => row.kind === 'status')).toMatchObject({ groupKey: 'activity:chats', status: { state: 'load-failed' } });
    expect(rows.some((row) => row.kind === 'empty')).toBe(false);
  });

  test('an empty Chats list loading shows on its header and adds no row', () => {
    const input = args([]);
    input.chatGroup = group([], { id: 'managed-chats' });
    input.groupStatusByKey = new Map([['activity:chats', { state: 'loading', directory: null, canGrantAccess: false }]]);
    const rows = buildSessionSidebarRowModel(input).rows;
    expect(rows.find((row) => row.kind === 'activity-header' && row.activityKey === 'chats')).toMatchObject({ loading: true });
    expect(rows.some((row) => row.kind === 'status')).toBe(false);

    // Loaded and still empty, the caption stays with its "+", and loading and
    // loaded hold the same rows, so nothing below moves.
    input.groupStatusByKey = new Map([['activity:chats', { state: 'ready', directory: null, canGrantAccess: false }]]);
    const ready = buildSessionSidebarRowModel(input);
    expect(ready.rows.find((row) => row.kind === 'activity-header' && row.activityKey === 'chats')).toMatchObject({ loading: false });
    expect(ready.stickyHeaders.some((header) => header.kind === 'activity' && header.id === 'chats')).toBe(true);
    expect(ready.rows.map((row) => row.key)).toEqual(rows.map((row) => row.key));
  });

  test('a collapsed folder retains activity coverage from nested folders without flattening subtasks', () => {
    const child = node('child');
    child.session.parentSessionId = 'parent';
    const parent = node('parent', [child]);
    const input = args([project([group([parent])])]);
    input.foldersMap = {
      '/repo': [
        { id: 'outer', name: 'Outer', createdAt: 1, sessionIds: [] },
        { id: 'inner', name: 'Inner', parentId: 'outer', createdAt: 1, sessionIds: ['parent', 'child'] },
      ]
    };
    input.collapsedFolders = new Set(['outer']);
    const model = buildSessionSidebarRowModel(input);
    const folder = model.rows.find((row) => row.kind === 'folder-header');
    if (!folder || folder.kind !== 'folder-header') throw new Error('Missing outer folder');
    expect(folder.nodes).toEqual([]);
    expect(folder.activityNodes).toEqual([parent]);
    expect(folder.activityNodes[0]?.children).toEqual([child]);
    expect(model.rows.filter((row) => row.kind === 'folder-header')).toHaveLength(1);
    expect(model.rows.some((row) => row.kind === 'session')).toBe(false);
  });

  test('sessions inside a folder sit one level deeper than ungrouped sessions', () => {
    const child = node('child');
    child.session.parentSessionId = 'in-folder';
    const input = args([project([group([node('in-folder', [child]), node('top-level')])])]);
    input.foldersMap = {
      '/repo': [
        { id: 'outer', name: 'Outer', createdAt: 1, sessionIds: [] },
        { id: 'inner', name: 'Inner', parentId: 'outer', createdAt: 1, sessionIds: ['in-folder'] },
      ]
    };
    input.expandedParents = new Set(['project:active:in-folder']);
    const rows = buildSessionSidebarRowModel(input).rows.filter((row) => row.kind === 'folder-header' || row.kind === 'session');

    expect(rows.map((row) => (row.kind === 'session' ? `${row.node.session.sessionId}@${row.depth}` : row.displayName))).toEqual([
      'Outer', 'Outer / Inner', 'in-folder@1', 'child@2', 'top-level@0',
    ]);
  });

  test('builds the folder-heavy 25,000-session projection without duplicating descendant storage', () => {
    const sessions = Array.from({ length: 25_000 }, (_, index) => node(`session-${index}`));
    const input = args([project([group(sessions)])]);
    input.foldersMap = {
      '/repo': Array.from({ length: 1_250 }, (_, folderIndex) => ({
        id: `folder-${folderIndex}`,
        name: `Folder ${folderIndex}`,
        createdAt: folderIndex,
        sessionIds: Array.from({ length: 20 }, (_, itemIndex) => `session-${folderIndex * 20 + itemIndex}`),
      })),
    };

    const model = buildSessionSidebarRowModel(input);

    expect(model.rows.filter((row) => row.kind === 'folder-header')).toHaveLength(1_250);
    expect(model.rows.filter((row) => row.kind === 'session')).toHaveLength(25_000);
    expect(model.selectionDescendantIds).toHaveLength(25_000);
    expect(model.rows).toHaveLength(26_251);
  });

  test('emits loading, failure, and permission status rows without treating them as empty success', () => {
    for (const state of ['loading', 'load-failed', 'permission-denied'] as const) {
      const main = group([]);
      const input = args([project([main])]);
      input.groupStatusByKey = new Map([['project-a:main', { state, directory: '/repo', canGrantAccess: state === 'permission-denied' }]]);
      expect(buildSessionSidebarRowModel(input).rows.some((row) => row.kind === 'status' && row.status.state === state)).toBe(true);
    }
  });

  test('resolves sticky identity from logical row ranges', () => {
    const first = project([group([node('a')])]);
    const second = { ...project([group([node('b')])]), project: { id: 'project-b', normalizedPath: '/repo-b' } };
    const model = buildSessionSidebarRowModel(args([first, second]));
    const secondHeader = model.stickyHeaders.find((header) => header.id === 'project-b');

    expect(secondHeader).toBeDefined();
    expect(resolveSessionSidebarStickyHeader(model.stickyHeaders, secondHeader?.rowIndex ?? 0)?.id).toBe('project-b');
  });

  {
    test('Chats reveal three chats and never count pinned chats against that limit', () => {
      const chats = [node('pinned-1'), node('pinned-2'), ...Array.from({ length: 6 }, (_, index) => node(`chat-${index}`))];
      const input = args([]);
      input.chatGroup = group(chats, { id: 'managed-chats' });
      input.pinnedSessionIds = pinnedIds('pinned-1', 'pinned-2');

      const model = buildSessionSidebarRowModel(input);
      const shown = model.rows.filter((row) => row.kind === 'session').map((row) => row.node.session.sessionId);

      expect(shown).toContain('pinned-1');
      expect(shown).toContain('pinned-2');
      expect(shown.filter((id) => id.startsWith('chat-'))).toHaveLength(3);
      const control = model.rows.find((row) => row.kind === 'show-control');
      expect(control).toMatchObject({ more: true, fewer: false, currentCount: 3, increment: 7 });
    });
  }

  test('pinned project sessions spend the reveal limit', () => {
    const nodes = [node('pinned-1'), node('pinned-2'), ...Array.from({ length: 8 }, (_, index) => node(`s${index}`))];
    const input = args([project([group(nodes)])]);
    input.pinnedSessionIds = pinnedIds('pinned-1', 'pinned-2');

    expect(buildSessionSidebarRowModel(input).rows.filter((row) => row.kind === 'session')).toHaveLength(7);
  });

  test('an empty worktree group is open whatever was saved, with no rows under it', () => {
    const worktree = group([], { id: 'worktree:/wt', label: 'feature', isMain: false, directory: '/wt', folderScopeKey: '/wt' });
    const input = args([project([group([node('root')]), worktree])]);
    input.collapsedGroups = new Set(['project-a:worktree:/wt']);

    const rows = buildSessionSidebarRowModel(input).rows;
    const header = rows.find((row) => row.kind === 'group-header');

    expect(header).toMatchObject({ empty: true, collapsed: false });
    expect(rows.at(-1)).toBe(header);
  });

  test('a worktree group with sessions keeps its saved collapse', () => {
    const worktree = group([node('wt-session')], { id: 'worktree:/wt', label: 'feature', isMain: false, directory: '/wt', folderScopeKey: '/wt' });
    const input = args([project([group([]), worktree])]);
    input.collapsedGroups = new Set(['project-a:worktree:/wt']);

    const rows = buildSessionSidebarRowModel(input).rows;

    expect(rows.find((row) => row.kind === 'group-header')).toMatchObject({ empty: false, collapsed: true });
    expect(rows.some((row) => row.kind === 'session')).toBe(false);
  });

  test('a folder keeps its saved collapse while its sessions are still loading', () => {
    const input = args([project([group([])])]);
    input.foldersMap = { '/repo': [{ id: 'outer', name: 'Outer', createdAt: 1, sessionIds: ['not-loaded-yet'] }] };
    input.collapsedFolders = new Set(['outer']);
    const folderRow = () => buildSessionSidebarRowModel(input).rows.find((row) => row.kind === 'folder-header');

    input.groupStatusByKey = new Map([['project-a:main', { state: 'loading', directory: null, canGrantAccess: false }]]);
    expect(folderRow()).toMatchObject({ empty: false, collapsed: true });

    input.groupStatusByKey = new Map([['project-a:main', { state: 'ready', directory: '/repo', canGrantAccess: false }]]);
    expect(folderRow()).toMatchObject({ empty: true, collapsed: false });
  });

  describe('works', () => {
    const worktree = (sessions: SessionNode[], id = 'wt') => group(sessions, {
      id: `worktree:/${id}`, label: id, branch: `feature/${id}`, isMain: false, directory: `/${id}`, folderScopeKey: `/${id}`,
      worktree: { path: `/${id}`, projectDirectory: '/repo', branch: `feature/${id}`, label: id },
    });
    const listedOf = (rows: ReturnType<typeof buildSessionSidebarRowModel>['rows']) => rows.flatMap((row) => (
      row.kind === 'activity-header' ? [`zone:${row.activityKey}`]
        : row.kind === 'project-header' ? [`project:${row.section.project.id}`]
          : row.kind === 'group-header' ? [`work:${row.group.id}@${row.depth}${row.mixed ? ':mixed' : ''}`]
            : row.kind === 'folder-header' ? [`folder:${row.displayName}`]
              : row.kind === 'session' ? [`${row.renderContext}:${row.node.session.sessionId}@${row.depth}`]
                : []
    ));

    test('a worktree is listed among the project root works at the place of its latest session, spending one slot', () => {
      // Order: wt-new (in the worktree) is the most recent session, then root-a,
      // then wt-old (an older session in that worktree's tree), then root-b.
      const work = worktree([node('wt-old', [node('wt-new')])]);
      const roots = Array.from({ length: 8 }, (_, index) => node(`r${index}`));
      const input = args([project([group(roots), work])]);
      input.sessionOrderIndex = new Map([['r0', 0], ['wt-new', 1], ['wt-old', 9], ...roots.slice(1).map((root, index) => [root.session.sessionId, index + 2] as const)]);
      input.collapsedGroups = new Set(['project-a:worktree:/wt']);

      const listed = listedOf(buildSessionSidebarRowModel(input).rows);
      expect(listed).toEqual([
        'project:project-a', 'project:r0@0', 'work:worktree:/wt@0',
        'project:r1@0', 'project:r2@0', 'project:r3@0', 'project:r4@0', 'project:r5@0',
      ]);
    });

    test('Detailed rows give the works under a project two lines, and keep what nests inside them on one', () => {
      const work = worktree([node('wt-1')]);
      const input = args([project([group([node('root', [node('child')])]), work])]);
      input.detailedZoneRows = true;
      input.expandedParents = new Set(['project:active:root']);
      input.draftsByGroupKey = new Map([
        ['project-a:main', [{ id: 'd1', directory: '/repo', projectId: 'project-a', text: 'next', mentions: [], attachments: [], createdAt: 1, updatedAt: 1 }]],
      ]);

      const detailedOf = buildSessionSidebarRowModel(input).rows.flatMap((row) => (
        row.kind === 'session' ? [`${row.node.session.sessionId}:${row.detailed === true}`]
          : row.kind === 'draft' ? [`draft:${row.detailed}`]
            : row.kind === 'group-header' ? [`work:${row.detailed}`]
              : []
      ));
      expect(detailedOf).toEqual(['draft:true', 'root:true', 'child:false', 'work:true', 'wt-1:false']);
    });

    test('a worktree with no session closes the project root list', () => {
      const input = args([project([group([node('root')]), worktree([])])]);
      input.sessionOrderIndex = new Map([['root', 0]]);
      expect(listedOf(buildSessionSidebarRowModel(input).rows)).toEqual(['project:project-a', 'project:root@0', 'work:worktree:/wt@0']);
    });

    test('a session work In work lists leaves its project when the collection moves it', () => {
      const input = args([project([group([node('working'), node('other')])])]);
      input.workEntries = sessionWorks([timelineItem('working')]);
      input.movedSessionIds = new Set(['working']);

      expect(listedOf(buildSessionSidebarRowModel(input).rows)).toEqual([
        'zone:work', 'mixed-compact:working@0', 'project:project-a', 'project:other@0',
      ]);
    });

    test('a worktree work In work lists is its group row naming its project, out of the drag sort, and leaves its project', () => {
      const work = worktree([node('a1'), node('a2')]);
      const input = args([project([group([node('root')]), work])]);
      input.workEntries = [{ kind: 'group', groupKey: 'project-a:worktree:/wt', projectId: 'project-a', group: work }];
      input.movedGroupKeys = new Set(['project-a:worktree:/wt']);

      const model = buildSessionSidebarRowModel(input);
      expect(listedOf(model.rows)).toEqual([
        'zone:work', 'work:worktree:/wt@0:mixed', 'project:a1@1', 'project:a2@1', 'project:project-a', 'project:root@0',
      ]);
    });

    test('a worktree work kept in its project too keeps every row key unique and shares its collapse', () => {
      const work = worktree([node('a1')]);
      const input = args([project([group([]), work])]);
      input.workEntries = [{ kind: 'group', groupKey: 'project-a:worktree:/wt', projectId: 'project-a', group: work }];
      input.collapsedGroups = new Set(['project-a:worktree:/wt']);

      const model = buildSessionSidebarRowModel(input);
      const headers = model.rows.filter((row) => row.kind === 'group-header');
      expect(headers.map((row) => row.kind === 'group-header' && `${row.mixed}:${row.collapsed}`)).toEqual(['true:true', 'false:true']);
      expect(new Set(model.rows.map((row) => row.key)).size).toBe(model.rows.length);
    });

    test('the list by time lists the works of every project in one zone, without project headers', () => {
      const work = worktree([node('a1')]);
      const second: ProjectSection = { project: { id: 'project-b', normalizedPath: '/other' }, groups: [group([], { directory: '/other' })] };
      const input = args([project([group([node('root')]), work]), second]);
      input.pinnedItems = [timelineItem('pinned')];
      input.workEntries = sessionWorks([timelineItem('working')]);
      input.timeEntries = undatedTimeline([
        { kind: 'session', item: timelineItem('b1', { projectId: 'project-b' }) },
        { kind: 'group', groupKey: 'project-a:worktree:/wt', projectId: 'project-a', group: work },
        { kind: 'session', item: timelineItem('root') },
      ]);

      expect(listedOf(buildSessionSidebarRowModel(input).rows)).toEqual([
        'zone:pinned', 'mixed-compact:pinned@0', 'zone:work', 'mixed-compact:working@0',
        'zone:timeline', 'mixed-compact:b1@0', 'work:worktree:/wt@0:mixed', 'project:a1@1', 'mixed-compact:root@0',
      ]);

      input.collapsedActivities = new Set(['timeline']);
      expect(listedOf(buildSessionSidebarRowModel(input).rows).slice(-1)).toEqual(['zone:timeline']);
    });

    test('the list by time shows one line while sessions load and one per failed directory', () => {
      const second: ProjectSection = { project: { id: 'project-b', normalizedPath: '/other' }, groups: [group([], { directory: '/other' })] };
      const third: ProjectSection = { project: { id: 'project-c', normalizedPath: '/third' }, groups: [group([], { directory: '/third' })] };
      const input = args([project([group([])]), second, third]);
      input.timeEntries = [];
      input.groupStatusByKey = new Map([
        ['project-a:main', { state: 'loading' as const, directory: null, canGrantAccess: false }],
        ['project-b:main', { state: 'loading' as const, directory: null, canGrantAccess: false }],
        ['project-c:main', { state: 'load-failed' as const, directory: '/third', canGrantAccess: false }],
      ]);

      const statusesOf = () => buildSessionSidebarRowModel(input).rows.flatMap((row) => (row.kind === 'status' ? [`${row.status.state}:${row.groupKey}`] : []));
      expect(statusesOf()).toEqual(['loading:project-a:main', 'load-failed:project-c:main']);

      // A project with listed works needs no line, as under its own header.
      input.timeEntries = undatedTimeline(sessionWorks([timelineItem('a1')]));
      expect(statusesOf()).toEqual(['loading:project-b:main', 'load-failed:project-c:main']);
    });

    test('single-project mode keeps its project and picker whatever the grouping', () => {
      const input = args([project([group([node('root')])])]);
      input.singleProjectMode = true;
      input.singleProjectId = 'project-a';
      input.timeEntries = undatedTimeline(sessionWorks([timelineItem('root')]));

      expect(listedOf(buildSessionSidebarRowModel(input).rows)).toEqual(['project:project-a', 'project:root@0']);
    });

    test('a worktree filed into a folder of the project root renders inside it, and only there', () => {
      const work = worktree([node('a1')]);
      const input = args([project([group([node('root')]), work])]);
      input.foldersMap = { '/repo': [{ id: 'f', name: 'Releases', createdAt: 1, sessionIds: ['worktree:/wt'] }] };

      expect(listedOf(buildSessionSidebarRowModel(input).rows)).toEqual([
        'project:project-a', 'folder:Releases', 'work:worktree:/wt@1', 'project:a1@2', 'project:root@0',
      ]);

      // Folded away In work, the folder holds nothing of it.
      input.movedGroupKeys = new Set(['project-a:worktree:/wt']);
      input.workEntries = [{ kind: 'group', groupKey: 'project-a:worktree:/wt', projectId: 'project-a', group: work }];
      expect(listedOf(buildSessionSidebarRowModel(input).rows)).toEqual([
        'zone:work', 'work:worktree:/wt@0:mixed', 'project:a1@1', 'project:project-a', 'folder:Releases', 'project:root@0',
      ]);
    });
  });

  describe('multi-run rows', () => {
    const runMember = (id: string): Session => ({
      ...session(id),
      metadata: withMultiRunMembership({ metadata: null }, {
        version: 1, sessionID: id, group: { kind: 'id', id: '9f512893-6e63-4e49-a534-5de733ca103e' },
        groupSlug: 'fix-auth', role: 'run', providerID: 'anthropic', modelID: 'claude', title: 'Fix auth',
      }),
    });
    const runIndex = buildMultiRunIndex([runMember('lane-1'), runMember('lane-2')], () => '/repo');
    const runKey = [...runIndex.runs.keys()][0] ?? '';

    test('a run In work lists is one row even when a worktree work sits between its members', () => {
      const work = group([node('wt-1')], {
        id: 'worktree:/wt', label: 'wt', branch: 'feature/wt', isMain: false, directory: '/wt', folderScopeKey: '/wt',
        worktree: { path: '/wt', projectDirectory: '/repo', branch: 'feature/wt', label: 'wt' },
      });
      const input = args([project([group([node('lane-1'), node('lane-2')]), work])]);
      input.runIndex = runIndex;
      input.workEntries = [
        { kind: 'session', item: timelineItem('lane-1') },
        { kind: 'group', groupKey: 'project-a:worktree:/wt', projectId: 'project-a', group: work },
        { kind: 'session', item: timelineItem('lane-2') },
      ];
      input.movedSessionIds = new Set(['lane-1', 'lane-2']);
      input.movedGroupKeys = new Set(['project-a:worktree:/wt']);
      const runRows = buildSessionSidebarRowModel(input).rows.filter((row) => row.kind === 'run');
      expect(runRows).toHaveLength(1);
      expect(runRows[0]?.kind === 'run' && runRows[0].laneNodes.map((lane) => lane.session.sessionId)).toEqual(['lane-1', 'lane-2']);
    });

    test('lanes collapse into one run row at the first lane, outside selection', () => {
      const input = args([project([group([node('lane-1'), node('other'), node('lane-2')])])]);
      input.runIndex = runIndex;
      const model = buildSessionSidebarRowModel(input);
      const listed = model.rows.flatMap((row) => (row.kind === 'run' ? [`run:${row.run.title}`] : row.kind === 'session' ? [row.node.session.sessionId] : []));

      expect(listed).toEqual(['run:Fix auth', 'other']);
      expect(model.selectionEntries.map((entry) => entry.id)).toEqual(['other']);
    });

    test('an expanded run lists its lanes one level deeper', () => {
      const input = args([project([group([node('lane-1'), node('lane-2')])])]);
      input.runIndex = runIndex;
      input.expandedParents = new Set([runExpansionKey('project', runKey)]);
      const rows = buildSessionSidebarRowModel(input).rows.filter((row) => row.kind === 'run' || row.kind === 'session');

      expect(rows.map((row) => (row.kind === 'session' ? `${row.node.session.sessionId}@${row.depth}` : `run@${row.depth}`))).toEqual(['run@0', 'lane-1@1', 'lane-2@1']);
    });

    test('a run inside a folder and its lanes sit one level deeper', () => {
      const input = args([project([group([node('lane-1'), node('lane-2')])])]);
      input.runIndex = runIndex;
      input.foldersMap = { '/repo': [{ id: 'folder-a', name: 'Folder', createdAt: 1, sessionIds: ['lane-1', 'lane-2'] }] };
      input.expandedParents = new Set([runExpansionKey('project', runKey)]);
      const rows = buildSessionSidebarRowModel(input).rows.filter((row) => row.kind === 'run' || row.kind === 'session');

      expect(rows.map((row) => (row.kind === 'session' ? `${row.node.session.sessionId}@${row.depth}` : `run@${row.depth}`))).toEqual(['run@1', 'lane-1@2', 'lane-2@2']);
    });

    test('a run spends one slot of the reveal limit', () => {
      const nodes = [node('lane-1'), node('lane-2'), ...Array.from({ length: 7 }, (_, index) => node(`s${index}`))];
      const input = args([project([group(nodes)])]);
      input.runIndex = runIndex;
      const model = buildSessionSidebarRowModel(input);

      expect(model.rows.filter((row) => row.kind === 'run')).toHaveLength(1);
      expect(model.rows.filter((row) => row.kind === 'session')).toHaveLength(6);
    });

    test('an In work run row opens to its lanes as one-line rows and carries the sessions that block them', () => {
      const input = args([]);
      input.runIndex = runIndex;
      input.detailedZoneRows = true;
      input.workEntries = sessionWorks([
        timelineItem('lane-1', { blockingBadgeSessionScopes: [{ directory: '/repo', sessionIDs: ['lane-1', 'lane-1-child'] }] }),
        timelineItem('lane-2', { blockingBadgeSessionScopes: [{ directory: '/repo', sessionIDs: ['lane-2'] }] }),
      ]);
      const run = buildSessionSidebarRowModel(input).rows.find((row) => row.kind === 'run');
      expect(run?.kind === 'run' && [...run.blockingSessionIds]).toEqual(['lane-1', 'lane-1-child', 'lane-2']);
      expect(run).toMatchObject({ detailed: true, expanded: false });

      input.expandedParents = new Set([runExpansionKey('timeline-mixed', runKey)]);
      const lanes = buildSessionSidebarRowModel(input).rows.flatMap((row) => (row.kind === 'session' ? [`${row.node.session.sessionId}:${row.renderContext}`] : []));
      expect(lanes).toEqual(['lane-1:mixed-compact', 'lane-2:mixed-compact']);
    });

  });

  describe('zone selection scope', () => {
    const lane = (id: string): Session => ({
      ...session(id),
      metadata: withMultiRunMembership({ metadata: null }, {
        version: 1, sessionID: id, group: { kind: 'id', id: '9f512893-6e63-4e49-a534-5de733ca103e' },
        groupSlug: 'fix-auth', role: 'run', providerID: 'anthropic', modelID: 'claude', title: 'Fix auth',
      }),
    });

    test('every row a zone lists selects within that zone, and select all stays inside it', () => {
      const work = group([node('wt-1')], {
        id: 'worktree:/wt', label: 'wt', branch: 'feature/wt', isMain: false, directory: '/wt', folderScopeKey: '/wt',
        worktree: { path: '/wt', projectDirectory: '/repo', branch: 'feature/wt', label: 'wt' },
      });
      const input = args([project([group([node('other'), node('lane-1'), node('lane-2')]), work])]);
      input.runIndex = buildMultiRunIndex([lane('lane-1'), lane('lane-2')], () => '/repo');
      const runKey = [...input.runIndex.runs.keys()][0] ?? '';
      input.pinnedItems = [timelineItem('pinned')];
      input.workEntries = [
        { kind: 'session', item: timelineItem('working', { node: node('working', [node('btw')]) }) },
        { kind: 'session', item: timelineItem('lane-1') },
        { kind: 'session', item: timelineItem('lane-2') },
        { kind: 'group', groupKey: 'project-a:worktree:/wt', projectId: 'project-a', group: work },
      ];
      input.movedSessionIds = new Set(['pinned', 'working', 'lane-1', 'lane-2']);
      input.movedGroupKeys = new Set(['project-a:worktree:/wt']);
      input.expandedParents = new Set(['mixed-compact:active:working', runExpansionKey('mixed-compact', runKey)]);
      input.sessionOwnerById = new Map([['wt-1', { projectId: 'project-a', projectRoot: '/repo', scopeDirectory: '/wt', kind: 'worktree' }]]);

      const model = buildSessionSidebarRowModel(input);
      const scopeOf = (id: string) => model.selectionEntries.find((entry) => entry.id === id)?.scopeKey;

      expect(['working', 'btw', 'lane-1', 'lane-2', 'wt-1'].map(scopeOf)).toEqual(Array(5).fill('activity:work'));
      expect(scopeOf('pinned')).toBe('activity:pinned');
      expect(scopeOf('other')).toBeNull();
      // Folder ownership stays the session's own.
      expect(model.rows.find((row) => row.kind === 'session' && row.node.session.sessionId === 'wt-1')).toMatchObject({ ownerKey: getWorkFolderOwnerKey('/wt') });

      const all = deriveSessionRowBulkSelectAll(model.selectionEntries, model.selectionDescendantIds, 'activity:work');
      expect([...(all?.ids ?? [])].sort()).toEqual(['btw', 'lane-1', 'lane-2', 'working', 'wt-1']);
    });

    test('select all takes the sessions of folded worktree works and runs in the zone without unfolding them', () => {
      const work = group([node('wt-1', [node('wt-1-child', [])])], {
        id: 'worktree:/wt', label: 'wt', branch: 'feature/wt', isMain: false, directory: '/wt', folderScopeKey: '/wt',
        worktree: { path: '/wt', projectDirectory: '/repo', branch: 'feature/wt', label: 'wt' },
      });
      const input = args([project([group([node('other'), node('lane-1'), node('lane-2')]), work])]);
      input.runIndex = buildMultiRunIndex([lane('lane-1'), lane('lane-2')], () => '/repo');
      input.pinnedItems = [timelineItem('pinned')];
      input.workEntries = [
        { kind: 'session', item: timelineItem('working') },
        { kind: 'session', item: timelineItem('lane-1') },
        { kind: 'session', item: timelineItem('lane-2') },
        { kind: 'group', groupKey: 'project-a:worktree:/wt', projectId: 'project-a', group: work },
      ];
      input.movedSessionIds = new Set(['pinned', 'working', 'lane-1', 'lane-2']);
      input.movedGroupKeys = new Set(['project-a:worktree:/wt']);
      input.collapsedGroups = new Set(['project-a:worktree:/wt']);

      const model = buildSessionSidebarRowModel(input);
      const sessionRows = model.rows.flatMap((row) => (row.kind === 'session' ? [row.node.session.sessionId] : []));

      // Folded: neither the run's lanes nor the worktree's sessions get rows.
      expect(sessionRows.filter((id) => ['lane-1', 'lane-2', 'wt-1', 'wt-1-child'].includes(id))).toEqual([]);
      const all = deriveSessionRowBulkSelectAll(model.selectionEntries, model.selectionDescendantIds, 'activity:work');
      expect([...(all?.ids ?? [])].sort()).toEqual(['lane-1', 'lane-2', 'working', 'wt-1', 'wt-1-child']);
      // Folded sessions have no row, so a Shift range never lands on them.
      expect(model.selectionEntries.filter((entry) => entry.rowKey === null).map((entry) => entry.id).sort()).toEqual(['lane-1', 'lane-2', 'wt-1']);
      expect(model.selectionWorks.map((entry) => entry.group.id)).toEqual(['worktree:/wt']);
    });

    test('select all in the zone takes what Show more and a folded folder hold back in an open worktree work', () => {
      const ids = Array.from({ length: 12 }, (_, index) => `wt-${index}`);
      const work = group(ids.map((id) => node(id)), {
        id: 'worktree:/wt', label: 'wt', branch: 'feature/wt', isMain: false, directory: '/wt', folderScopeKey: '/wt',
        worktree: { path: '/wt', projectDirectory: '/repo', branch: 'feature/wt', label: 'wt' },
      });
      const input = args([project([group([node('other')]), work])]);
      input.workEntries = [{ kind: 'group', groupKey: 'project-a:worktree:/wt', projectId: 'project-a', group: work }];
      input.movedGroupKeys = new Set(['project-a:worktree:/wt']);
      input.foldersMap = { '/wt': [{ id: 'kept', name: 'Kept', createdAt: 1, sessionIds: ['wt-11'] }] };
      input.collapsedFolders = new Set(['kept']);

      const model = buildSessionSidebarRowModel(input);
      const sessionRows = model.rows.flatMap((row) => (row.kind === 'session' ? [row.node.session.sessionId] : []));
      expect(sessionRows.filter((id) => id.startsWith('wt-')).length).toBeLessThan(11);
      expect(sessionRows).not.toContain('wt-11');
      const all = deriveSessionRowBulkSelectAll(model.selectionEntries, model.selectionDescendantIds, 'activity:work');
      expect([...(all?.ids ?? [])].sort()).toEqual([...ids].sort());
    });

    test('the list by time is a zone of its own, apart from In work above it', () => {
      const input = args([project([group([node('t1'), node('t2')])])]);
      input.workEntries = sessionWorks([timelineItem('working')]);
      input.timeEntries = undatedTimeline(sessionWorks([timelineItem('t1'), timelineItem('t2')]));
      const model = buildSessionSidebarRowModel(input);

      expect(model.selectionEntries.map((entry) => `${entry.id}:${entry.scopeKey}`))
        .toEqual(['working:activity:work', 't1:activity:timeline', 't2:activity:timeline']);
      expect(deriveSessionRowBulkSelectAll(model.selectionEntries, model.selectionDescendantIds, 'activity:timeline')?.ids).toEqual(['t1', 't2']);
    });
  });

  test('retains current session authority when presentation filters the row out', () => {
    const authoritative = project([group([node('hidden')])]);
    const input = args([]);
    input.authoritativeSections = [authoritative];

    expect(buildSessionSidebarRowModel(input).sessionById.get('hidden')?.sessionId).toBe('hidden');
  });
});

describe('date headings in the list by time', () => {
  const today = new Date(2026, 10, 25).getTime();
  const at = (month: number, day: number, year = 2026): number => new Date(year, month - 1, day, 12).getTime();
  type Activity = number | 'lead' | 'unstarted';
  const activityOf = (value: Activity): SessionSidebarTimelineEntry['activity'] => (
    value === 'lead' || value === 'unstarted' ? { kind: value } : { kind: 'active', at: value }
  );
  const dated = (id: string, activity: Activity, overrides: Partial<SessionSidebarActivityItem> = {}): SessionSidebarTimelineEntry => (
    { kind: 'session', item: timelineItem(id, overrides), activity: activityOf(activity) }
  );
  const worktreeWork = (id: string, sessions: SessionNode[], activity: Activity): SessionSidebarTimelineEntry => ({
    kind: 'group', groupKey: `project-a:worktree:/${id}`, projectId: 'project-a', activity: activityOf(activity),
    group: group(sessions, {
      id: `worktree:/${id}`, label: id, branch: id, isMain: false, directory: `/${id}`, folderScopeKey: `/${id}`,
      worktree: { path: `/${id}`, projectDirectory: '/repo', branch: id, label: id },
    }),
  });
  const timeline = (entries: SessionSidebarTimelineEntry[], change?: (input: SessionSidebarRowModelArgs) => void) => {
    const input = args([project([group([])])]);
    input.timeEntries = entries;
    input.timelineTodayStart = today;
    change?.(input);
    return buildSessionSidebarRowModel(input);
  };
  const outline = (model: ReturnType<typeof buildSessionSidebarRowModel>) => model.rows.flatMap((row) => {
    switch (row.kind) {
      case 'activity-header': return [`zone:${row.activityKey}`];
      case 'date-header': return [row.day ? `${row.day.relation}:${row.day.dayKey}` : 'no sessions'];
      case 'session': return [`${row.node.session.sessionId}@${row.depth}`];
      case 'run': return [`run:${row.laneNodes.map((lane) => lane.session.sessionId).join('+')}`];
      case 'group-header': return [`work:${row.group.label}`];
      default: return [];
    }
  });

  test('heads each day once, newest first, with no heading for a day without work', () => {
    const model = timeline([
      dated('a', at(11, 25)), dated('b', today + 1),
      dated('c', at(11, 24)),
      dated('d', at(3, 3)), worktreeWork('archived', [], at(3, 3)),
      dated('e', at(12, 31, 2025)),
    ]);
    expect(outline(model)).toEqual([
      'zone:timeline',
      'today:2026-11-25', 'a@0', 'b@0',
      'yesterday:2026-11-24', 'c@0',
      'date:2026-03-03', 'd@0', 'work:archived',
      'date:2025-12-31', 'e@0',
    ]);
    const days = model.rows.flatMap((row) => (row.kind === 'date-header' ? [row.day?.sameYear] : []));
    expect(days).toEqual([true, true, true, false]);
    expect(new Set(model.rows.map((row) => row.key)).size).toBe(model.rows.length);
  });

  test('what leads the list stays above the first day, and works with no session yet trail under their own heading', () => {
    const model = timeline([
      dated('pinned', 'lead'), worktreeWork('space', [], 'lead'),
      dated('a', at(11, 25)),
      dated('old', at(1, 2)),
      worktreeWork('fresh', [], 'unstarted'), worktreeWork('stopped', [], 'unstarted'),
    ]);
    expect(outline(model)).toEqual([
      'zone:timeline', 'pinned@0', 'work:space',
      'today:2026-11-25', 'a@0',
      'date:2026-01-02', 'old@0',
      'no sessions', 'work:fresh', 'work:stopped',
    ]);
  });

  test('a work ordered above an older day stays under the day above it', () => {
    expect(outline(timeline([dated('c', at(11, 24)), dated('a', at(11, 25)), dated('d', at(3, 3))]))).toEqual([
      'zone:timeline', 'yesterday:2026-11-24', 'c@0', 'a@0', 'date:2026-03-03', 'd@0',
    ]);
  });

  test('subagent sessions stay under their parent\'s day, and the tree lines end with it', () => {
    const parent = (): SessionNode => ({ session: session('parent'), children: [{ session: session('child', 'parent'), children: [], worktree: null }], worktree: null });
    const entries = [dated('parent', at(11, 25), { node: parent() }), dated('q', at(11, 24))];
    const shown = timeline(entries, (input) => {
      input.expandedParents = new Set(['mixed-compact:active:parent']);
    });
    expect(outline(shown)).toEqual(['zone:timeline', 'today:2026-11-25', 'parent@0', 'child@1', 'yesterday:2026-11-24', 'q@0']);
    const child = shown.rows.find((row) => row.kind === 'session' && row.node.session.sessionId === 'child');
    expect(child?.treeGuides).toEqual([{ level: 1, end: true }]);
    expect(shown.rows.filter((row) => row.kind === 'date-header').every((row) => row.treeGuides === undefined)).toBe(true);
  });

  test('hiding subagent sessions removes their rows but keeps siblings and grandchildren out of the tree', () => {
    const parentNode = (): SessionNode => ({
      session: session('parent'),
      children: [
        { session: session('child', 'parent'), children: [], worktree: null },
        { session: session('sibling'), children: [], worktree: null },
      ],
      worktree: null,
    });
    const build = (showSubagentSessions: boolean) => timeline([dated('parent', at(11, 25), { node: parentNode() })], (input) => {
      input.expandedParents = new Set(['mixed-compact:active:parent']);
      input.showSubagentSessions = showSubagentSessions;
    });
    expect(outline(build(true))).toEqual(['zone:timeline', 'today:2026-11-25', 'parent@0', 'child@1', 'sibling@1']);
    expect(outline(build(false))).toEqual(['zone:timeline', 'today:2026-11-25', 'parent@0', 'sibling@1']);
    expect(build(false).rows.some((row) => row.kind === 'session' && row.node.session.sessionId === 'child')).toBe(false);
  });

  test('hiding subagent sessions still shows a review child row', () => {
    const reviewNode = (): SessionNode => ({
      session: session('parent'),
      children: [{
        session: session('review', 'parent', {
          metadata: { ohpichamber: { kind: 'review', originalSessionID: 'parent' } },
        }),
        children: [],
        worktree: null,
      }],
      worktree: null,
    });
    const model = timeline([dated('parent', at(11, 25), { node: reviewNode() })], (input) => {
      input.expandedParents = new Set(['mixed-compact:active:parent']);
      input.showSubagentSessions = false;
    });
    expect(outline(model)).toEqual(['zone:timeline', 'today:2026-11-25', 'parent@0', 'review@1']);
  });

  test('the lanes of a run stay together under the day of the newest one', () => {
    const lanes = ['lane-1', 'lane-2'];
    const model = timeline([dated('lane-1', at(11, 25)), dated('x', at(11, 24)), dated('lane-2', at(11, 23))], (input) => {
      input.runIndex = buildMultiRunIndex(lanes.map((id) => ({
        ...session(id),
        metadata: withMultiRunMembership({ metadata: null }, {
          version: 1, sessionID: id, group: { kind: 'id', id: '9f512893-6e63-4e49-a534-5de733ca103e' },
          groupSlug: 'fix-auth', role: 'run', providerID: 'anthropic', modelID: 'claude', title: 'Fix auth',
        }),
      })), () => '/repo');
    });
    expect(outline(model)).toEqual(['zone:timeline', 'today:2026-11-25', 'run:lane-1+lane-2', 'yesterday:2026-11-24', 'x@0']);
  });

  test('only the list by time is headed by day: Pinned, In work, a custom section and search are not', () => {
    const model = timeline([dated('a', at(11, 25)), dated('c', at(11, 24))], (input) => {
      input.pinnedItems = [timelineItem('pinned')];
      input.workEntries = sessionWorks([timelineItem('working')]);
      input.blocks = [
        { kind: 'pinned' }, { kind: 'work' },
        { kind: 'custom', id: 'mine', name: 'Mine', entries: sessionWorks([timelineItem('custom')]), hideWhenEmpty: false, preview: false },
        { kind: 'projects' },
      ];
    });
    expect(outline(model)).toEqual([
      'zone:pinned', 'pinned@0', 'zone:work', 'working@0', 'zone:section:mine', 'custom@0',
      'zone:timeline', 'today:2026-11-25', 'a@0', 'yesterday:2026-11-24', 'c@0',
    ]);
    const searched = timeline([dated('a', at(11, 25))], (input) => {
      input.mode = 'search';
      input.contentSearchResults = [];
    });
    expect(searched.rows.some((row) => row.kind === 'date-header')).toBe(false);
    const collapsed = timeline([dated('a', at(11, 25))], (input) => {
      input.collapsedActivities = new Set(['timeline']);
    });
    expect(outline(collapsed)).toEqual(['zone:timeline']);
  });

  test('a worktree archived today stays under Today above a subagent whose parent is gone', () => {
    // `orphan` is a subagent whose parent is not loaded, so it shows as a top-level row;
    // `kid` nests under `root`. The worktree's only session was active today and is archived.
    const kid = session('kid', 'root');
    const orphan = session('orphan', 'gone');
    const rootNode: SessionNode = { session: session('root'), children: [{ session: kid, children: [], worktree: null }], worktree: null };
    const wt = group([], {
      id: 'worktree:/wt', label: 'wt', branch: 'wt', isMain: false, directory: '/wt', folderScopeKey: '/wt',
      worktree: { path: '/wt', projectDirectory: '/repo', branch: 'wt', label: 'wt' },
    });
    const workIndex = buildSidebarWorkIndex([project([group([{ session: orphan, children: [], worktree: null }, rootNode]), wt])]);
    const values = new Map([['wt-old', at(11, 25)], ['orphan', at(11, 24)], ['root', at(11, 20)], ['kid', at(11, 19)]]);
    const orderValueOf = (entry: Session): number => values.get(entry.sessionId) ?? 0;
    const orderedSessions = [orphan, rootNode.session, kid];
    const known = new Set([...orderedSessions.map((entry) => entry.sessionId), 'wt-old']);
    const archive = buildWorktreeArchiveAnchors({
      groupWorks: workIndex.groupWorks,
      archivedSessions: [{ ...session('wt-old'), displayPath: '/wt' }],
      orderedSessions,
      orderValueOf,
      isPinned: () => false,
      isTopLevel: (entry) => !(entry.parentSessionId && known.has(entry.parentSessionId)),
    });
    const entries = buildTimelineEntries({
      orderedSessions,
      workIndex,
      archive,
      include: () => true,
      isExcluded: () => false,
      orderValueOf,
      isPinned: () => false,
      rootDrafts: [],
      toWorkEntries: (refs) => refs.map((ref): SessionSidebarWorkEntry => (ref.kind === 'group'
        ? { kind: 'group', groupKey: ref.key, projectId: ref.projectId, group: ref.group }
        : { kind: 'session', item: timelineItem(ref.rootSessionId, ref.rootSessionId === 'root' ? { node: rootNode } : {}) })),
    });
    const model = timeline([...entries], (input) => {
      input.expandedParents = new Set(['mixed-compact:active:root']);
    });
    expect(outline(model)).toEqual([
      'zone:timeline',
      'today:2026-11-25', 'work:wt',
      'yesterday:2026-11-24', 'orphan@0',
      'date:2026-11-20', 'root@0', 'kid@1',
    ]);
  });

  test('a subagent whose parent is gone, promoted today, gets Today above yesterday\'s root', () => {
    // The lifecycle order compares the orphan with a root by their baseline times (Nov 23 and
    // Nov 24), so it sorts the orphan below the root although it was active today.
    resetSessionOrdering();
    const dayAt = (id: string, day: number, parentSessionId?: string): Session => ({ ...session(id, parentSessionId), createdAt: at(11, day), updatedAt: at(11, day) });
    const orphan = dayAt('orphan', 23, 'gone');
    const root = dayAt('root', 24);
    const kid = dayAt('kid', 24, 'root');
    const ranks = new Map([['orphan', at(11, 25)]]);
    const orderedSessions = orderSessionsByLifecycleScopes([orphan, root, kid], new Set(), ranks);
    expect(orderedSessions.map((entry) => entry.sessionId)).toEqual(['root', 'kid', 'orphan']);
    const rootNode: SessionNode = { session: root, children: [{ session: kid, children: [], worktree: null }], worktree: null };
    const workIndex = buildSidebarWorkIndex([project([group([rootNode, { session: orphan, children: [], worktree: null }])])]);
    const orderValueOf = (entry: Session): number => getSessionLifecycleOrderValue(entry, ranks);
    const entries = buildTimelineEntries({
      orderedSessions,
      workIndex,
      archive: buildWorktreeArchiveAnchors({
        groupWorks: workIndex.groupWorks, archivedSessions: [], orderedSessions, orderValueOf, isPinned: () => false, isTopLevel: (entry) => entry.sessionId !== 'kid',
      }),
      include: () => true,
      isExcluded: () => false,
      orderValueOf,
      isPinned: () => false,
      rootDrafts: [],
      toWorkEntries: (refs) => refs.map((ref): SessionSidebarWorkEntry => ({
        kind: 'session',
        item: timelineItem(ref.kind === 'session' ? ref.rootSessionId : ref.key, ref.kind === 'session' && ref.rootSessionId === 'root' ? { node: rootNode } : {}),
      })),
    });
    const model = timeline([...entries], (input) => {
      input.expandedParents = new Set(['mixed-compact:active:root']);
    });
    expect(outline(model)).toEqual([
      'zone:timeline',
      'today:2026-11-25', 'orphan@0',
      'yesterday:2026-11-24', 'root@0', 'kid@1',
    ]);
  });

  test('at midnight today becomes yesterday under the same row key', () => {
    const entries = [dated('a', at(11, 25)), dated('c', at(11, 24))];
    const before = timeline(entries);
    const after = timeline(entries, (input) => {
      input.timelineTodayStart = new Date(2026, 10, 26).getTime();
    });
    expect(outline(after)).toEqual(['zone:timeline', 'yesterday:2026-11-25', 'a@0', 'date:2026-11-24', 'c@0']);
    const keys = (model: typeof before) => model.rows.flatMap((row) => (row.kind === 'date-header' ? [row.key] : []));
    expect(keys(after)).toEqual(keys(before));
  });
});
