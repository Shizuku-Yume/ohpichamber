import { describe, expect, test, beforeEach, afterEach, spyOn } from 'bun:test';
import type { Session } from '@ohpichamber/agent-contract';
import { canonicalSession } from '@/components/session/sidebar/test-utils/canonicalSession';
import { hostFilesystem } from '@/lib/host-filesystem';
import { switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { ensureChatsRootDirectory } from '@/lib/chatDirectories';
import { useSessionPinnedStore } from '@/stores/useSessionPinnedStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { EMPTY_SIDEBAR_SECTION_FILTER, DEFAULT_PIN_LIST, type CustomSidebarSection, type SidebarSectionEntry } from '@/lib/sidebarSections';
import { resolveSidebarSectionMembership, resolveVisibleSidebarSections } from './sectionMembership';
import { buildSidebarWorkFacts, EMPTY_SIDEBAR_LIVE_FACTS, type SidebarLiveFacts } from './workFacts';
import { getSessionPinList, isSessionPinned } from '@/lib/sessionPins';
import { buildSidebarWorkIndex, orderSidebarWorks, type SidebarWorkRef } from '../works/sidebarWorks';
import { resolveGlobalSessionDirectory } from '@/stores/globalSessionStructure';
import { buildSessionSidebarRowModel, type SessionSidebarBlock, type SessionSidebarWorkEntry } from '../sessionSidebarRowModel';
import { isChatDirectoryPath } from '@/lib/chatDirectories';
import type { SessionNode } from '../types';

const CHATS_ROOT = '/srv/chats';
const CHAT_DIR = `${CHATS_ROOT}/2026-11-29/session-chat-1`;
const PIN_LIST_ID = 'sTask05release';

let runtime = 0;
const nextRuntime = () => switchRuntimeEndpoint({ apiBaseUrl: 'https://pinlist-chain.test', runtimeKey: `pinlist-chain-${++runtime}` });
let home: ReturnType<typeof spyOn>;

beforeEach(async () => {
  useGlobalSessionsStore.getState().resetForRuntimeSwitch();
  nextRuntime();
  home = spyOn(hostFilesystem, 'getFilesystemHomeInfo').mockResolvedValue({ home: '/home/user', chatsRoot: CHATS_ROOT });
  await ensureChatsRootDirectory();
});

afterEach(() => {
  home.mockRestore();
});

const chatSession = (pinList: string | null): Session => {
  const chat = canonicalSession('chat-1', CHAT_DIR, {
    title: 'Pinned plain chat',
    metadata: pinList === null
      ? { isPinned: true, ohpichamber: { pinned: { at: 1000 } } }
      : { isPinned: true, ohpichamber: { pinned: { at: 1000, list: pinList } } },
  });
  // The pinned store derives its ids from the global sessions store, the way
  // the live sidebar does once the canonical session list lands.
  useGlobalSessionsStore.getState().applySnapshot([chat], []);
  return chat;
};

// Reproduces the exact wiring of SessionProjectCollection.sectionCandidates,
// including how collection.rootSessions is built: sessionCollection derives it
// from `sessions`, which is orderedSessions filtered to project sessions only —
// so a chat is never in rootSessionIds even though it is a listed root.
const sectionCandidatesOf = (orderedSessions: readonly Session[], opts: {
  showPinned: boolean;
  customPinSections: boolean;
  customTimeSections: boolean;
  rootSessionIds: ReadonlySet<string>;
}) => {
  const workIndex = buildSidebarWorkIndex([]);
  const pinnedIds = useSessionPinnedStore.getState().ids;
  const sessionRef = (session: Session): SidebarWorkRef => {
    const chat = isChatDirectoryPath(resolveGlobalSessionDirectory(session));
    const ref = chat ? undefined : workIndex.bySessionId.get(session.sessionId);
    return ref?.kind === 'session' && ref.rootSessionId === session.sessionId
      ? ref
      : { kind: 'session', key: `session:${session.sessionId}`, projectId: chat ? null : null, rootSessionId: session.sessionId, chat };
  };
  const isPinnedRoot = (session: Session): boolean => (
    session.archivedAt === undefined
    && !session.parentSessionId
    && isSessionPinned(pinnedIds, resolveGlobalSessionDirectory(session), session.sessionId)
  );
  const pinnedSessions = opts.showPinned
    ? orderedSessions.filter((session) => {
      if (!isPinnedRoot(session)) return false;
      const pinList = getSessionPinList(session);
      return pinList === DEFAULT_PIN_LIST || (pinList === null && !isChatDirectoryPath(resolveGlobalSessionDirectory(session)));
    })
    : [];
  let all: SidebarWorkRef[] = [];
  if (opts.customTimeSections) {
    all = orderSidebarWorks(orderedSessions, workIndex, (session) => (
      session.archivedAt === undefined && (!isChatDirectoryPath(resolveGlobalSessionDirectory(session)) || (opts.customPinSections && isPinnedRoot(session)))
    ), new Map(), (session) => isChatDirectoryPath(resolveGlobalSessionDirectory(session)) ? sessionRef(session) : undefined);
  }
  return { pinned: pinnedSessions.map(sessionRef), all };
};

const pinSection = (claims: boolean): CustomSidebarSection => ({
  kind: 'custom', id: 'sTask05sec', name: 'Release checks', grouping: 'time',
  filter: { ...EMPTY_SIDEBAR_SECTION_FILTER, pins: [PIN_LIST_ID] },
  claims, hideWhenEmpty: false,
});

const sectionsWithPinList = (claims: boolean): SidebarSectionEntry[] => [
  { kind: 'builtin', id: 'pages' },
  { kind: 'builtin', id: 'chats' },
  { kind: 'builtin', id: 'pinned' },
  pinSection(claims),
  { kind: 'builtin', id: 'work' },
  { kind: 'builtin', id: 'projects' },
];

const liveFacts: SidebarLiveFacts = EMPTY_SIDEBAR_LIVE_FACTS;

const membershipOf = (
  orderedSessions: readonly Session[],
  sections: SidebarSectionEntry[],
  candidates: { pinned: readonly SidebarWorkRef[]; all: readonly SidebarWorkRef[] },
) => {
  const visibleSections = resolveVisibleSidebarSections({
    sections,
    hiddenSections: [],
    draft: null,
    draftIsNew: false,
    show: { chats: true, pinned: true, work: true },
    keepWorkInPlace: false,
    keepPinnedInPlace: true,
    customSections: true,
    pages: true,
  });
  const sessionById = new Map(orderedSessions.map((session) => [session.sessionId, session]));
  const factsByKey = new Map<string, ReturnType<typeof buildSidebarWorkFacts>>();
  return {
    visibleSections,
    membership: resolveSidebarSectionMembership({
      sections: visibleSections,
      pinned: candidates.pinned,
      work: [],
      isPinned: () => true,
      all: candidates.all,
      projectIds: new Set(),
      factsOf: (ref) => {
        const cached = factsByKey.get(ref.key);
        if (cached) return cached;
        const facts = buildSidebarWorkFacts(ref, {
          sessionById,
          childrenMap: new Map(),
          runKeyBySessionId: new Map(),
          live: liveFacts,
          planSessionIds: new Set(),
          folderByMember: new Map(),
        });
        factsByKey.set(ref.key, facts);
        return facts;
      },
      now: 1_000_000,
    }),
  };
};

describe('pinned plain chat in a pin list section (C37 chain)', () => {
  test('the metadata pin list round-trips through getSessionPinList', () => {
    const chat = chatSession(PIN_LIST_ID);
    expect(getSessionPinList(chat)).toBe(PIN_LIST_ID);
    expect(isChatDirectoryPath(resolveGlobalSessionDirectory(chat))).toBe(true);
  });

  test('a chat pinned into a named list enters the section candidates and matches the pin section', () => {
    const chat = chatSession(PIN_LIST_ID);
    const candidates = sectionCandidatesOf([chat], { showPinned: true, customPinSections: true, customTimeSections: true, rootSessionIds: new Set<string>() });

    // The chat must not be in the default-pinned bucket (its list is named).
    expect(candidates.pinned).toEqual([]);
    // It must be in `all` so a custom pin section can list it.
    expect(candidates.all.map((ref) => ref.key)).toEqual(['session:chat-1']);
    expect(candidates.all[0]).toMatchObject({ chat: true });

    const { membership } = membershipOf([chat], sectionsWithPinList(true), candidates);
    expect(membership.custom.get('sTask05sec')?.map((ref) => ref.key)).toEqual(['session:chat-1']);
    // claims: true → the chat leaves Chats.
    expect([...membership.claimedKeys]).toEqual(['session:chat-1']);
  });

  test('the row model lists the chat row inside the custom section, not only under Chats', () => {
    const chat = chatSession(PIN_LIST_ID);
    const candidates = sectionCandidatesOf([chat], { showPinned: true, customPinSections: true, customTimeSections: true, rootSessionIds: new Set<string>() });
    const { membership, visibleSections } = membershipOf([chat], sectionsWithPinList(true), candidates);

    // Reproduce the collection's toWorkEntries conversion (location-aware).
    const node: SessionNode = { session: chat, children: [], worktree: null };
    const refs = membership.custom.get('sTask05sec') ?? [];
    const entries: SessionSidebarWorkEntry[] = refs.flatMap((ref) => (
      ref.kind === 'session' ? [{ kind: 'session' as const, item: { node, projectId: null, groupDirectory: CHAT_DIR, secondaryMeta: { projectLabel: null, branchLabel: null, inSpace: false } } }] : []
    ));
    expect(entries).toHaveLength(1);

    const blocks = visibleSections.flatMap((section): SessionSidebarBlock[] => {
      if (section.kind === 'custom' && section.section.id === 'sTask05sec') {
        return [{ kind: 'custom', id: section.section.id, name: section.section.name, entries, hideWhenEmpty: false, preview: false }];
      }
      if (section.kind === 'chats') return [{ kind: 'chats' }];
      return [];
    });

    const chatNode: SessionNode = { session: chat, children: [], worktree: null };
    const model = buildSessionSidebarRowModel({
      mode: 'normal',
      sections: [],
      authoritativeSections: [],
      chatGroup: {
        id: 'managed-chats', label: '', branch: null, description: null, isMain: true, worktree: null,
        directory: CHATS_ROOT, folderScopeKey: CHATS_ROOT, sessions: [chatNode],
      },
      archivedChatGroup: null,
      pinnedItems: [],
      pinnedWorktrees: [],
      workEntries: [],
      timeEntries: null,
      draftsByGroupKey: new Map(),
      movedSessionIds: membership.claimedKeys.has('session:chat-1') ? new Set(['chat-1']) : new Set<string>(),
      movedGroupKeys: new Set(),
      detailedZoneRows: false,
      showSubagentSessions: true,
      foldersMap: {},
      collapsedProjects: new Set(),
      collapsedGroups: new Set(),
      collapsedFolders: new Set(),
      collapsedActivities: new Set(),
      expandedParents: new Set(),
      visibleCountByContainer: new Map(),
      pinnedSessionIds: useSessionPinnedStore.getState().ids,
      sessionOrderIndex: new Map(),
      groupStatusByKey: new Map(),
      sessionOwnerById: new Map(),
      folderAuthorityByOwner: new Map(),
      activeProjectId: null,
      singleProjectMode: false,
      singleProjectId: null,
      showOnlyMainWorkspace: false,
      hideDirectoryControls: false,
      blocks,
    });

    // The custom section must emit a session row for the chat.
    const sectionRows = model.rows.filter((row) => row.kind === 'session' && row.key.includes('section:sTask05sec'));
    expect(sectionRows.map((row) => row.kind === 'session' ? row.node.session.sessionId : '')).toEqual(['chat-1']);
    // And because claims is true, the chat must NOT also render under Chats.
    const chatsRows = model.rows.filter((row) => row.kind === 'session' && row.key.includes('activity:chats'));
    expect(chatsRows).toEqual([]);
  });
});
