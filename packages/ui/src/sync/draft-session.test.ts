import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { canonicalClient } from '@/api/canonicalClient';
import type { ProjectEntry } from '@/lib/api/types';
import { CHAT_DRAFT_PROJECT_ID } from '@/lib/chatDirectories';
import { hostFilesystem } from '@/lib/host-filesystem';
import { clearWorktreeRemoval, markWorktreeRemoving } from '@/lib/worktrees/worktreeRemovalState';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useConfigStore } from '@/stores/useConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionWorktreeStore } from './session-worktree-store';
import { createSessionWithDraftLifecycle } from './draft-materialize';
import { useSessionUIStore, type NewSessionDraftState } from './session-ui-store';
import { getDeferredSafeStorage } from '@/stores/utils/safeStorage';
import { installHarness } from './session-ui-store-test-harness';

const h = installHarness();
const { hostSession, stub } = h;

// The probe result type of the real availability method; not re-declared here
// as literals so a widened union upstream cannot silently invalidate fakes.
type Availability = Awaited<ReturnType<typeof hostFilesystem.getDirectoryAvailability>>;
type PrepareSessionInput = Parameters<typeof canonicalClient.prepareSession>[0];
type DiscardPreparedSessionInput = Parameters<typeof canonicalClient.discardPreparedSession>[0];

// Every awaited chain in these tests is a continuation of already-resolved or
// explicitly resolved promises — microtasks, never timers — so a bounded
// microtask drain is the deterministic replacement for a wall-clock settle.
const flushMicrotasks = async (turns = 40) => {
  for (let turn = 0; turn < turns; turn += 1) await Promise.resolve();
};

const draftState = (overrides: Partial<NewSessionDraftState>): NewSessionDraftState => ({
  draftId: 1,
  open: false,
  directoryOverride: null,
  parentID: null,
  target: 'chat',
  ...overrides,
});

describe('openNewSessionDraft project binding', () => {
  const projectA: ProjectEntry = { id: 'proj-a', path: '/projects/alpha', label: 'Alpha' };
  const projectB: ProjectEntry = { id: 'proj-b', path: '/projects/beta', label: 'Beta' };

  const DRAFT_TARGET_KEY = 'oc.chatInput.lastDraftTarget';

  beforeEach(() => {
    getDeferredSafeStorage().removeItem(DRAFT_TARGET_KEY);
    useSessionUIStore.setState({
      currentSessionId: null,
      currentSessionDirectory: null,
      newSessionDraft: draftState({}),
    });
    useSessionWorktreeStore.setState({ availableWorktreesByProject: new Map() });
    useProjectsStore.setState({
      projects: [projectA, projectB],
      activeProjectId: projectA.id,
    });
    useDirectoryStore.getState().setDirectory(projectB.path, { showOverlay: false });
  });

  afterEach(() => {
    getDeferredSafeStorage().removeItem(DRAFT_TARGET_KEY);
  });

  test('defaults an implicit draft to Chat when active project differs', () => {
    useSessionUIStore.getState().openNewSessionDraft();
    const draft = useSessionUIStore.getState().newSessionDraft;

    expect(draft.open).toBe(true);
    expect(draft.target).toBe('chat');
    expect(draft.selectedProjectId).toBeNull();
    expect(draft.directoryOverride).toBeNull();
  });

  test('paints a project default before discovery and does not undo a later manual choice', async () => {
    const original = useConfigStore.getState();
    const activation = Promise.withResolvers<void>();
    useConfigStore.setState({
      activateDirectory: () => activation.promise,
      providers: [],
      settingsDefaultsLoaded: false,
      settingsDefaultModel: 'global/model',
      isConnected: false,
    });
    useProjectsStore.setState({ projects: [{ ...projectA, defaultModel: 'project/model', defaultVariant: 'high' }, projectB] });
    try {
      useSessionUIStore.getState().openNewSessionDraft({ selectedProjectId: projectA.id });
      expect(useConfigStore.getState().currentProviderId).toBe('project');
      expect(useConfigStore.getState().currentModelId).toBe('model');
      expect(useConfigStore.getState().currentVariant).toBe('high');
      useConfigStore.setState({ currentProviderId: 'manual', currentModelId: 'chosen', selectionSource: 'manual' });
      activation.resolve();
      await flushMicrotasks();
      expect(useConfigStore.getState().currentProviderId).toBe('manual');
      expect(useConfigStore.getState().currentModelId).toBe('chosen');
    } finally {
      activation.resolve();
      useConfigStore.setState(original);
    }
  });

  test('paints the Chats default on a chat draft before discovery, and the project default on a project draft', () => {
    const original = useConfigStore.getState();
    useConfigStore.setState({
      // This activation intentionally never settles: the test asserts the
      // synchronously painted defaults, and a resolution would only race them.
      activateDirectory: () => Promise.withResolvers<void>().promise,
      providers: [],
      settingsDefaultsLoaded: false,
      isConnected: false,
      settingsDefaultModel: 'global/model',
      chatsDefaultModel: 'chat/model',
      chatsDefaultVariant: 'high',
    });
    useProjectsStore.setState({ projects: [{ ...projectA, defaultModel: 'project/model' }, projectB] });
    try {
      useSessionUIStore.getState().openNewSessionDraft({ target: 'chat' });
      expect(useConfigStore.getState()).toMatchObject({ currentProviderId: 'chat', currentModelId: 'model', currentVariant: 'high', currentAgentName: undefined });
      useSessionUIStore.getState().openNewSessionDraft({ selectedProjectId: projectA.id });
      expect(useConfigStore.getState().currentProviderId).toBe('project');
      useSessionUIStore.getState().openNewSessionDraft({ target: 'chat' });
      expect(useConfigStore.getState()).toMatchObject({ currentProviderId: 'chat', currentModelId: 'model' });
    } finally {
      useConfigStore.setState(original);
    }
  });

  test('an old draft activation cannot replace a newer draft default', async () => {
    const original = useConfigStore.getState();
    const activation = Promise.withResolvers<void>();
    useConfigStore.setState({ activateDirectory: () => activation.promise, providers: [], isConnected: false });
    useProjectsStore.setState({
      projects: [
        { ...projectA, defaultModel: 'alpha/model' },
        { ...projectB, defaultModel: 'beta/model' },
      ],
    });
    try {
      useSessionUIStore.getState().openNewSessionDraft({ selectedProjectId: projectA.id });
      useSessionUIStore.getState().openNewSessionDraft({ selectedProjectId: projectB.id });
      expect(useConfigStore.getState().currentProviderId).toBe('beta');
      activation.resolve();
      await flushMicrotasks();
      expect(useConfigStore.getState().currentProviderId).toBe('beta');
    } finally {
      activation.resolve();
      useConfigStore.setState(original);
    }
  });

  test('defaults an implicit draft to Chat when current directory is unmatched', () => {
    useDirectoryStore.getState().setDirectory('/external/worktree', { showOverlay: false });

    useSessionUIStore.getState().openNewSessionDraft();
    const draft = useSessionUIStore.getState().newSessionDraft;

    expect(draft.open).toBe(true);
    expect(draft.selectedProjectId).toBeNull();
    expect(draft.target).toBe('chat');
    expect(draft.directoryOverride).toBeNull();
  });

  test('respects an explicit Chat target over a recorded project target', () => {
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: projectA.id, directory: projectA.path, target: 'project' }),
    );

    useSessionUIStore.getState().openNewSessionDraft({ target: 'chat' });
    const draft = useSessionUIStore.getState().newSessionDraft;

    expect(draft.target).toBe('chat');
    expect(draft.selectedProjectId).toBeNull();
    expect(draft.directoryOverride).toBeNull();
  });

  test('prefers a live directory that matches a project over the recorded project target', () => {
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: projectA.id, directory: projectA.path, target: 'project' }),
    );
    useDirectoryStore.getState().setDirectory(projectB.path, { showOverlay: false });

    useSessionUIStore.getState().openNewSessionDraft();
    const draft = useSessionUIStore.getState().newSessionDraft;

    expect(draft.target).toBe('project');
    expect(draft.selectedProjectId).toBe(projectB.id);
    expect(draft.directoryOverride).toBe(projectB.path);
  });

  test('keeps an unmatched live directory as Chat and leaves the recorded project target untouched', async () => {
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: projectA.id, directory: projectA.path, target: 'project' }),
    );
    useDirectoryStore.getState().setDirectory('/external/worktree', { showOverlay: false });

    useSessionUIStore.getState().openNewSessionDraft();
    await flushMicrotasks();

    const draft = useSessionUIStore.getState().newSessionDraft;
    expect(draft.target).toBe('chat');
    expect(draft.selectedProjectId).toBeNull();
    expect(draft.directoryOverride).toBeNull();
    expect(JSON.parse(getDeferredSafeStorage().getItem(DRAFT_TARGET_KEY)!)).toEqual({
      projectId: projectA.id,
      directory: projectA.path,
      target: 'project',
    });
  });

  test('keeps a Chat draft directory and target after delayed stale-directory recovery', async () => {
    const originalActivateDirectory = useConfigStore.getState().activateDirectory;
    const activatedDirectories: Array<string | null> = [];
    useDirectoryStore.getState().setDirectory('/external/worktree', { showOverlay: false });
    useConfigStore.setState({
      activateDirectory: async (directory) => {
        activatedDirectories.push(directory ?? null);
      },
    });

    try {
      useSessionUIStore.getState().openNewSessionDraft({ target: 'chat' });
      expect(useSessionUIStore.getState().newSessionDraft).toMatchObject({
        target: 'chat',
        selectedProjectId: null,
        directoryOverride: null,
      });

      activatedDirectories.length = 0;
      await flushMicrotasks();

      expect(useSessionUIStore.getState().newSessionDraft).toMatchObject({
        target: 'chat',
        selectedProjectId: null,
        directoryOverride: null,
      });
      expect(JSON.parse(getDeferredSafeStorage().getItem(DRAFT_TARGET_KEY)!)).toEqual({
        projectId: null,
        directory: null,
        target: 'chat',
      });
      expect(activatedDirectories).toEqual([]);
    } finally {
      useConfigStore.setState({ activateDirectory: originalActivateDirectory });
    }
  });

  test('keeps a Chat draft that replaces a project draft while stale-directory recovery is pending', async () => {
    const originalGetDirectoryAvailability = hostFilesystem.getDirectoryAvailability;
    const originalActivateDirectory = useConfigStore.getState().activateDirectory;
    const availabilityCalls: string[] = [];
    const availabilityResolvers: Array<(value: Availability) => void> = [];
    useConfigStore.setState({ activateDirectory: async () => { } });
    hostFilesystem.getDirectoryAvailability = (directory) => {
      availabilityCalls.push(directory);
      const probe = Promise.withResolvers<Availability>();
      availabilityResolvers.push(probe.resolve);
      return probe.promise;
    };

    try {
      useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: '/external/worktree' });
      expect(useSessionUIStore.getState().newSessionDraft).toMatchObject({
        target: 'project',
        directoryOverride: '/external/worktree',
      });
      expect(availabilityCalls).toEqual(['/external/worktree']);

      // The draft flips to Chat while the availability probe is still pending,
      // keeping the live directory recovery is probing. The earlier directory
      // re-checks still match it, so only the post-await target re-check can
      // stop recovery from rewriting this Chat draft as a repaired project.
      const replacedDraft = useSessionUIStore.getState().newSessionDraft;
      useSessionUIStore.setState({
        newSessionDraft: {
          ...replacedDraft,
          draftId: replacedDraft.draftId + 1,
          target: 'chat',
          selectedProjectId: CHAT_DRAFT_PROJECT_ID,
        },
      });
      const persistedTargetBeforeResolution = getDeferredSafeStorage().getItem(DRAFT_TARGET_KEY);

      availabilityResolvers[0]('missing');
      await flushMicrotasks();

      expect(useSessionUIStore.getState().newSessionDraft).toMatchObject({
        target: 'chat',
        selectedProjectId: CHAT_DRAFT_PROJECT_ID,
        directoryOverride: '/external/worktree',
      });
      expect(getDeferredSafeStorage().getItem(DRAFT_TARGET_KEY)).toBe(persistedTargetBeforeResolution);
    } finally {
      hostFilesystem.getDirectoryAvailability = originalGetDirectoryAvailability;
      useConfigStore.setState({ activateDirectory: originalActivateDirectory });
    }
  });

  test('restores the recorded project target when no live directory is set', () => {
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: projectA.id, directory: projectA.path, target: 'project' }),
    );
    useDirectoryStore.setState({ currentDirectory: '' });

    useSessionUIStore.getState().openNewSessionDraft();
    const draft = useSessionUIStore.getState().newSessionDraft;

    expect(draft.target).toBe('project');
    expect(draft.selectedProjectId).toBe(projectA.id);
    expect(draft.directoryOverride).toBe(projectA.path);
  });

  test('repairs a stale persisted project directory through recovery', async () => {
    const originalGetDirectoryAvailability = hostFilesystem.getDirectoryAvailability;
    const originalActivateDirectory = useConfigStore.getState().activateDirectory;
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: projectA.id, directory: '/deleted/worktree', target: 'project' }),
    );
    useDirectoryStore.setState({ currentDirectory: '' });
    useConfigStore.setState({ activateDirectory: async () => { } });
    hostFilesystem.getDirectoryAvailability = async (): Promise<Availability> => 'missing';

    try {
      useSessionUIStore.getState().openNewSessionDraft();
      expect(useSessionUIStore.getState().newSessionDraft).toMatchObject({
        target: 'project',
        selectedProjectId: projectA.id,
        directoryOverride: '/deleted/worktree',
      });

      await flushMicrotasks();

      expect(useSessionUIStore.getState().newSessionDraft).toMatchObject({
        target: 'project',
        selectedProjectId: projectA.id,
        directoryOverride: projectA.path,
      });
    } finally {
      hostFilesystem.getDirectoryAvailability = originalGetDirectoryAvailability;
      useConfigStore.setState({ activateDirectory: originalActivateDirectory });
    }
  });

  test('keeps an unmatched live directory when it differs from the recorded project target', () => {
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: projectA.id, directory: projectA.path, target: 'project' }),
    );
    useDirectoryStore.getState().setDirectory('/external/worktree', { showOverlay: false });

    useSessionUIStore.getState().openNewSessionDraft({ automatic: true });
    const draft = useSessionUIStore.getState().newSessionDraft;

    expect(draft.target).toBe('project');
    expect(draft.selectedProjectId).toBeNull();
    expect(draft.directoryOverride).toBe('/external/worktree');
  });

  test('preserves the recorded project for an undiscovered worktree across consecutive cold draft opens', () => {
    const worktree = '/external/linked-worktree';
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: projectA.id, directory: worktree, target: 'project' }),
    );
    useDirectoryStore.setState({ currentDirectory: worktree });

    for (let launch = 0; launch < 2; launch += 1) {
      useSessionWorktreeStore.setState({ availableWorktreesByProject: new Map() });
      useSessionUIStore.getState().openNewSessionDraft({ automatic: true });
      expect(useSessionUIStore.getState().newSessionDraft).toMatchObject({
        target: 'project',
        selectedProjectId: projectA.id,
        directoryOverride: worktree,
      });
      useSessionUIStore.getState().closeNewSessionDraft();
    }
  });

  test('respects explicit directoryOverride over active project', () => {
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: projectA.id, directory: projectA.path, target: 'project' }),
    );

    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: '/projects/beta/src' });
    const draft = useSessionUIStore.getState().newSessionDraft;

    expect(draft.open).toBe(true);
    expect(draft.target).toBe('project');
    expect(draft.selectedProjectId).toBe(projectB.id);
    expect(draft.directoryOverride).toBe('/projects/beta/src');
  });

  test('respects explicit selectedProjectId over active project', () => {
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: projectA.id, directory: projectA.path, target: 'project' }),
    );

    useSessionUIStore.getState().openNewSessionDraft({ selectedProjectId: projectB.id });
    const draft = useSessionUIStore.getState().newSessionDraft;

    expect(draft.open).toBe(true);
    expect(draft.target).toBe('project');
    expect(draft.selectedProjectId).toBe(projectB.id);
    expect(draft.directoryOverride).toBe(projectB.path);
  });

  test('reopens an implicit draft on the project the target selector was last set to', () => {
    useSessionUIStore.getState().openNewSessionDraft({ selectedProjectId: projectB.id });
    useSessionUIStore.getState().closeNewSessionDraft();
    // A chat session leaves its managed scratch directory current; the project
    // to reopen on can only come from the recorded target.
    useDirectoryStore.getState().setDirectory(
      '/Users/tester/.config/ohpichamber/chats/ses_chat',
      { showOverlay: false },
    );

    useSessionUIStore.getState().openNewSessionDraft();
    const draft = useSessionUIStore.getState().newSessionDraft;

    expect(draft.target).toBe('project');
    expect(draft.selectedProjectId).toBe(projectB.id);
    expect(draft.directoryOverride).toBe(projectB.path);
  });

  test('setNewSessionDraftTarget records Chat, so the next implicit draft opens on Chat', () => {
    useSessionUIStore.getState().openNewSessionDraft({ selectedProjectId: projectB.id });
    useSessionUIStore.getState().setNewSessionDraftTarget({ projectId: CHAT_DRAFT_PROJECT_ID });
    useSessionUIStore.getState().closeNewSessionDraft();

    useSessionUIStore.getState().openNewSessionDraft();

    expect(useSessionUIStore.getState().newSessionDraft.target).toBe('chat');
  });

  test('keeps the Chat default for a record written before the target was stored', () => {
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: projectB.id, directory: projectB.path }),
    );

    useSessionUIStore.getState().openNewSessionDraft();

    expect(useSessionUIStore.getState().newSessionDraft.target).toBe('chat');
  });

  test('a chat scratch directory forwarded as override opens a chat draft', () => {
    // "New session in the current directory" callers forward the current
    // session's directory even when that session is a chat; its scratch
    // directory names no project.
    useSessionUIStore.getState().openNewSessionDraft({
      directoryOverride: '/Users/tester/.config/ohpichamber/chats/ses_chat',
    });
    const draft = useSessionUIStore.getState().newSessionDraft;

    expect(draft.target).toBe('chat');
    expect(draft.directoryOverride).toBeNull();
  });

  test('a chat scratch override opens Chat even when the recorded target is a project', () => {
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: projectB.id, directory: projectB.path, target: 'project' }),
    );

    useSessionUIStore.getState().openNewSessionDraft({
      directoryOverride: '/Users/tester/.config/ohpichamber/chats/ses_chat',
    });

    expect(useSessionUIStore.getState().newSessionDraft.target).toBe('chat');
  });

  test('falls back to Chat when the last project target no longer exists', () => {
    getDeferredSafeStorage().setItem(
      DRAFT_TARGET_KEY,
      JSON.stringify({ projectId: 'proj-removed', directory: '/projects/removed', target: 'project' }),
    );

    useSessionUIStore.getState().openNewSessionDraft();

    expect(useSessionUIStore.getState().newSessionDraft.target).toBe('chat');
  });
});

describe('createSession draft lifecycle', () => {
  let originalCreateSession: typeof canonicalClient.createSession;
  let originalGetDirectoryAvailability: typeof hostFilesystem.getDirectoryAvailability;
  let originalProjects: ReturnType<typeof useProjectsStore.getState>['projects'];
  let originalActiveProjectId: ReturnType<typeof useProjectsStore.getState>['activeProjectId'];
  let originalDirectoryState: ReturnType<typeof useDirectoryStore.getState>;
  let originalClientDirectory: string | undefined;
  let originalLastDirectory: string | null;

  beforeEach(() => {
    originalCreateSession = canonicalClient.createSession;
    originalGetDirectoryAvailability = hostFilesystem.getDirectoryAvailability;
    originalProjects = useProjectsStore.getState().projects;
    originalActiveProjectId = useProjectsStore.getState().activeProjectId;
    originalDirectoryState = useDirectoryStore.getState();
    originalClientDirectory = hostFilesystem.getDirectory();
    originalLastDirectory = getDeferredSafeStorage().getItem('lastDirectory');
    useSessionUIStore.setState({
      currentSessionId: null,
      currentSessionDirectory: null,
      newSessionDraft: draftState({ open: true, directoryOverride: '/projects/alpha', title: 'Draft title' }),
    });
  });

  afterEach(() => {
    canonicalClient.createSession = originalCreateSession;
    hostFilesystem.getDirectoryAvailability = originalGetDirectoryAvailability;
    useProjectsStore.setState({ projects: originalProjects, activeProjectId: originalActiveProjectId });
    useDirectoryStore.setState(originalDirectoryState, true);
    hostFilesystem.setDirectory(originalClientDirectory ?? undefined);
    if (originalLastDirectory === null) {
      getDeferredSafeStorage().removeItem('lastDirectory');
    } else {
      getDeferredSafeStorage().setItem('lastDirectory', originalLastDirectory);
    }
  });

  test('keeps the draft open when session creation fails', async () => {
    canonicalClient.createSession = async () => {
      throw new Error('offline');
    };

    const session = await createSessionWithDraftLifecycle('Draft title', '/projects/alpha');

    expect(session).toBeNull();
    expect(useSessionUIStore.getState().newSessionDraft.open).toBe(true);
    expect(useSessionUIStore.getState().newSessionDraft.title).toBe('Draft title');
  });

  test('rewrites an implicit new-chat draft to the active project before the session is created', async () => {
    useProjectsStore.setState({
      projects: [{ id: 'project-main', path: '/projects/main', label: 'Main' }],
      activeProjectId: 'project-main',
    });
    useDirectoryStore.getState().setDirectory('/private/deleted-worktree', { showOverlay: false });
    hostFilesystem.getDirectoryAvailability = async (): Promise<Availability> => 'missing';

    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: '/private/deleted-worktree' });
    await flushMicrotasks();

    expect(useSessionUIStore.getState().newSessionDraft.directoryOverride).toBe('/projects/main');
    expect(useSessionUIStore.getState().newSessionDraft.selectedProjectId).toBe('project-main');
    expect(getDeferredSafeStorage().getItem('lastDirectory')).toBe('/private/deleted-worktree');
  });

  test('falls back to the current active project when a regular new-chat directory is missing', async () => {
    const createSessionCalls: Array<string | undefined> = [];
    useProjectsStore.setState({
      projects: [
        { id: 'project-draft', path: '/projects/draft', label: 'Draft' },
        { id: 'project-active', path: '/projects/active', label: 'Active' },
      ],
      activeProjectId: 'project-active',
    });
    useDirectoryStore.getState().setDirectory('/private/deleted-worktree', { showOverlay: false });
    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: '/private/deleted-worktree' });
    hostFilesystem.getDirectoryAvailability = async (): Promise<Availability> => 'missing';
    canonicalClient.createSession = async (request) => {
      createSessionCalls.push(h.resolvedDirectories.at(-1));
      return { session: hostSession('session-fallback', request.workspaceId) };
    };

    await createSessionWithDraftLifecycle('Draft title', '/private/deleted-worktree');

    expect(createSessionCalls).toEqual(['/projects/active']);
    expect(useDirectoryStore.getState().currentDirectory).toBe('/projects/active');
    expect(getDeferredSafeStorage().getItem('lastDirectory')).toBe('/projects/active');
  });

  test('keeps an explicitly pinned worktree directory unchanged', async () => {
    const createSessionCalls: Array<string | undefined> = [];
    useProjectsStore.setState({
      projects: [{ id: 'project-main', path: '/projects/main', label: 'Main' }],
      activeProjectId: 'project-main',
    });
    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: '/private/deleted-worktree', preserveDirectoryOverride: true });
    expect(useSessionUIStore.getState().newSessionDraft.preserveDirectoryOverride).toBe(true);
    hostFilesystem.getDirectoryAvailability = async (): Promise<Availability> => 'missing';
    canonicalClient.createSession = async (request) => {
      createSessionCalls.push(h.resolvedDirectories.at(-1));
      return { session: hostSession('session-pinned', request.workspaceId) };
    };

    await createSessionWithDraftLifecycle('Draft title', '/private/deleted-worktree');

    expect(createSessionCalls).toEqual(['/private/deleted-worktree']);
  });

  test('keeps a ChatInput-style current-directory draft recoverable when that path is missing', async () => {
    const createSessionCalls: Array<string | undefined> = [];
    useProjectsStore.setState({
      projects: [{ id: 'project-main', path: '/projects/main', label: 'Main' }],
      activeProjectId: 'project-main',
    });
    useDirectoryStore.getState().setDirectory('/private/deleted-worktree', { showOverlay: false });
    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: '/private/deleted-worktree' });
    expect(useSessionUIStore.getState().newSessionDraft.preserveDirectoryOverride).not.toBe(true);
    hostFilesystem.getDirectoryAvailability = async (): Promise<Availability> => 'missing';
    canonicalClient.createSession = async (request) => {
      createSessionCalls.push(h.resolvedDirectories.at(-1));
      return { session: hostSession('session-chat-input', request.workspaceId) };
    };

    await createSessionWithDraftLifecycle('Draft title', '/private/deleted-worktree');

    expect(createSessionCalls).toEqual(['/projects/main']);
  });

  test('keeps the stale directory when its availability cannot be confirmed', async () => {
    const createSessionCalls: Array<string | undefined> = [];
    useProjectsStore.setState({
      projects: [{ id: 'project-main', path: '/projects/main', label: 'Main' }],
      activeProjectId: 'project-main',
    });
    useDirectoryStore.getState().setDirectory('/private/unavailable-worktree', { showOverlay: false });
    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: '/private/unavailable-worktree' });
    hostFilesystem.getDirectoryAvailability = async (): Promise<Availability> => 'unknown';
    canonicalClient.createSession = async (request) => {
      createSessionCalls.push(h.resolvedDirectories.at(-1));
      return { session: hostSession('session-unavailable', request.workspaceId) };
    };

    await createSessionWithDraftLifecycle('Draft title', '/private/unavailable-worktree');

    expect(createSessionCalls).toEqual(['/private/unavailable-worktree']);
    expect(useDirectoryStore.getState().currentDirectory).toBe('/private/unavailable-worktree');
  });

  test('still creates against the active project when the draft is rewritten during the create probe', async () => {
    const createSessionCalls: Array<string | undefined> = [];
    const availabilityResolvers: Array<(value: Availability) => void> = [];
    useProjectsStore.setState({
      projects: [{ id: 'project-main', path: '/projects/main', label: 'Main' }],
      activeProjectId: 'project-main',
    });
    useDirectoryStore.getState().setDirectory('/private/deleted-worktree', { showOverlay: false });
    hostFilesystem.getDirectoryAvailability = () => {
      const probe = Promise.withResolvers<Availability>();
      availabilityResolvers.push(probe.resolve);
      return probe.promise;
    };
    canonicalClient.createSession = async (request) => {
      createSessionCalls.push(h.resolvedDirectories.at(-1));
      return { session: hostSession('session-race', request.workspaceId) };
    };

    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: '/private/deleted-worktree' });
    const createPromise = createSessionWithDraftLifecycle('Draft title', '/private/deleted-worktree');
    expect(availabilityResolvers.length).toBe(2);

    availabilityResolvers[0]('missing');
    await flushMicrotasks();
    expect(useSessionUIStore.getState().newSessionDraft.directoryOverride).toBe('/projects/main');

    availabilityResolvers[1]('missing');
    const session = await createPromise;

    expect(session).not.toBeNull();
    expect(createSessionCalls).toEqual(['/projects/main']);
  });

  test('does not persist a fallback when session creation fails', async () => {
    useProjectsStore.setState({
      projects: [{ id: 'project-main', path: '/projects/main', label: 'Main' }],
      activeProjectId: 'project-main',
    });
    useDirectoryStore.getState().setDirectory('/private/deleted-worktree', { showOverlay: false });
    useSessionUIStore.getState().openNewSessionDraft();
    hostFilesystem.getDirectoryAvailability = async (): Promise<Availability> => 'missing';
    canonicalClient.createSession = async () => {
      throw new Error('offline');
    };

    const session = await createSessionWithDraftLifecycle('Draft title', '/private/deleted-worktree');

    expect(session).toBeNull();
    expect(useDirectoryStore.getState().currentDirectory).toBe('/private/deleted-worktree');
    expect(getDeferredSafeStorage().getItem('lastDirectory')).toBe('/private/deleted-worktree');
  });
});

describe('defaultSessionMode in new session draft', () => {
  test('initializes new draft with defaultSessionMode from useUIStore', () => {
    useUIStore.setState({ defaultSessionMode: 'plan' });
    useSessionUIStore.getState().openNewSessionDraft();
    expect(useSessionUIStore.getState().newSessionDraft.mode).toBe('plan');

    useUIStore.setState({ defaultSessionMode: 'vibe' });
    useSessionUIStore.getState().openNewSessionDraft();
    expect(useSessionUIStore.getState().newSessionDraft.mode).toBe('vibe');

    useUIStore.setState({ defaultSessionMode: 'goal' });
    useSessionUIStore.getState().openNewSessionDraft();
    expect(useSessionUIStore.getState().newSessionDraft.mode).toBe('goal');
    expect(useSessionUIStore.getState().newSessionDraft.goalObjective).toEqual({ objective: '', tokenBudget: null });

    useUIStore.setState({ defaultSessionMode: 'main' });
    useSessionUIStore.getState().openNewSessionDraft();
    expect(useSessionUIStore.getState().newSessionDraft.mode).toBeUndefined();
  });

  test('explicit options.mode overrides defaultSessionMode', () => {
    useUIStore.setState({ defaultSessionMode: 'plan' });
    useSessionUIStore.getState().openNewSessionDraft({ mode: 'vibe' });
    expect(useSessionUIStore.getState().newSessionDraft.mode).toBe('vibe');
  });
});

describe('speculative session preparation in draft lifecycle', () => {
  test('openNewSessionDraft triggers prepareSession for directory', async () => {
    const prepareCalls: PrepareSessionInput[] = [];
    stub(canonicalClient, 'prepareSession', async (payload) => {
      prepareCalls.push(payload);
      return { ok: true, sessionId: 'ses-prep-1' };
    });
    useDirectoryStore.setState({ currentDirectory: '/repo' });
    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: '/repo' });
    await flushMicrotasks();
    expect(prepareCalls).toHaveLength(1);
    expect(prepareCalls[0]).toMatchObject({ projectId: 'project-a' });
  });

  test('closeNewSessionDraft triggers discardPreparedSession', async () => {
    const discardCalls: DiscardPreparedSessionInput[] = [];
    stub(canonicalClient, 'discardPreparedSession', async (payload) => {
      discardCalls.push(payload);
      return { ok: true };
    });
    useDirectoryStore.setState({ currentDirectory: '/repo' });
    useSessionUIStore.getState().openNewSessionDraft({ directoryOverride: '/repo' });
    await Promise.resolve();
    useSessionUIStore.getState().closeNewSessionDraft();
    await flushMicrotasks();
    expect(discardCalls).toHaveLength(1);
    expect(discardCalls[0]).toMatchObject({ workspaceId: expect.any(String) });
  });

  test('an automatic draft in a removing worktree does not prepare a worker', async () => {
    const prepare = stub(canonicalClient, 'prepareSession', async () => ({ ok: true, sessionId: 'ses-prep-1' }));
    const checkout = 'C:/repo/feature';
    const directory = checkout + '/src';
    markWorktreeRemoving(checkout);
    try {
      useDirectoryStore.setState({ currentDirectory: directory });
      useSessionUIStore.getState().openNewSessionDraft({ automatic: true, directoryOverride: directory });
      await flushMicrotasks();
      expect(useSessionUIStore.getState().newSessionDraft).toMatchObject({ open: true, directoryOverride: directory });
      expect(prepare).not.toHaveBeenCalled();
    } finally {
      clearWorktreeRemoval(checkout);
    }
  });
});
