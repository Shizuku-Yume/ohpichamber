import { describe, expect, test } from 'bun:test';
import type { SessionWorktreeAttachment } from '@/stores/types/sessionTypes';
import type { WorktreeMetadata } from '@/types/worktree';
import { hostFilesystem } from '@/lib/host-filesystem';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { registerWorkspaceDirectory } from '@/stores/globalSessions';
import type { NewSessionDraftState } from './draft-session-state';
import { useSessionWorktreeStore } from './session-worktree-store';
import { useSessionUIStore } from './session-ui-store';
import { installHarness } from './session-ui-store-test-harness';

const draftState = (overrides: Partial<NewSessionDraftState>): NewSessionDraftState => ({
  draftId: 1, open: false, directoryOverride: null, parentID: null, target: 'chat', ...overrides,
});

const worktree = (path: string, branch: string): WorktreeMetadata => ({
  path, branch, projectDirectory: '/repo', label: branch,
});

const h = installHarness();
const { hostSession, stub } = h;

describe('authoritative worktree routing', () => {
  const attachment: SessionWorktreeAttachment = {
    worktreeRoot: '/repo/worktrees/feat-a', cwd: '/repo/worktrees/feat-a/src', branch: 'feat-a',
    headState: 'branch', worktreeStatus: 'ready', worktreeSource: 'existing', legacy: false, degraded: false,
  };
  test('routes a selected session through its valid attached cwd', () => {
    useSessionWorktreeStore.getState().setAttachment('attached', attachment);
    useSessionUIStore.getState().setCurrentSession('attached');
    expect(useSessionUIStore.getState().currentSessionDirectory).toBe(attachment.cwd);
    expect(useSessionUIStore.getState().getDirectoryForSession('attached')).toBe(attachment.cwd);
  });
  test('uses the worktree root when its attached cwd is degraded', () => {
    useSessionWorktreeStore.getState().setAttachment('attached', { ...attachment, cwd: '/tmp/outside', degraded: true });
    useSessionUIStore.getState().setCurrentSession('attached');
    expect(useSessionUIStore.getState().currentSessionDirectory).toBe(attachment.worktreeRoot);
  });
  test('keeps a known missing-worktree selection in its native workspace scope', () => {
    const session = hostSession('missing', 'workspace-missing');
    registerWorkspaceDirectory(session.workspaceId, '/repo/.worktrees/gone');
    useGlobalSessionsStore.getState().upsertSession(session);
    const probe = stub(hostFilesystem, 'getDirectoryAvailability', async () => 'missing');
    useSessionUIStore.getState().setCurrentSession(session.sessionId);
    expect(useSessionUIStore.getState().currentSessionDirectory).toBe('/repo/.worktrees/gone');
    expect(probe).not.toHaveBeenCalled();
    expect(useGlobalSessionsStore.getState().entityById.get(session.sessionId)).toEqual(session);
  });
});


describe('draft materialization transition identity', () => {
  test('marks and consumes only the submitted draft session', () => {
    useSessionUIStore.setState({
      currentSessionId: null,
      currentSessionDirectory: null,
      materializedDraftSessionId: null,
      newSessionDraft: draftState({ open: true, target: 'project', directoryOverride: '/projects/alpha' }),
    });
    useSessionUIStore.getState().setCurrentSession(
      'session-created',
      '/projects/alpha',
      'submitted-draft',
    );

    expect(useSessionUIStore.getState().materializedDraftSessionId).toBe('session-created');

    useSessionUIStore.getState().clearMaterializedDraftSession('another-session');
    expect(useSessionUIStore.getState().materializedDraftSessionId).toBe('session-created');

    useSessionUIStore.getState().clearMaterializedDraftSession('session-created');
    expect(useSessionUIStore.getState().materializedDraftSessionId).toBeNull();
  });

  test('clears the marker when navigating from a draft to an existing session', () => {
    useSessionUIStore.setState({
      currentSessionId: null,
      currentSessionDirectory: null,
      materializedDraftSessionId: null,
      newSessionDraft: draftState({ open: true, target: 'project', directoryOverride: '/projects/alpha' }),
    });
    useSessionUIStore.getState().setCurrentSession(
      'session-created',
      '/projects/alpha',
      'submitted-draft',
    );
    useSessionUIStore.setState({
      newSessionDraft: draftState({ open: true, target: 'project', directoryOverride: '/projects/alpha' }),
    });
    useSessionUIStore.getState().setCurrentSession('session-existing', '/projects/alpha');

    expect(useSessionUIStore.getState().materializedDraftSessionId).toBeNull();
  });
});

describe('runtime worktree topology', () => {
  test('restores independent in-memory maps across A -> B -> A', () => {
    const topologyA = new Map<string, WorktreeMetadata[]>([['/repo', [worktree('/repo/a', 'a')]]]);
    const topologyB = new Map<string, WorktreeMetadata[]>([['/repo', [worktree('/repo/b', 'b')]]]);

    useSessionWorktreeStore.setState({ availableWorktreesByProject: topologyA, availableWorktrees: topologyA.get('/repo') });
    useSessionUIStore.getState().prepareForRuntimeSwitch('runtime-a');
    useSessionWorktreeStore.setState({ availableWorktreesByProject: topologyB, availableWorktrees: topologyB.get('/repo') });
    useSessionUIStore.getState().prepareForRuntimeSwitch('runtime-b');

    useSessionUIStore.getState().restoreForRuntimeSwitch('runtime-a');
    expect(useSessionWorktreeStore.getState().availableWorktreesByProject.get('/repo')?.[0]?.path).toBe('/repo/a');

    useSessionUIStore.getState().restoreForRuntimeSwitch('runtime-b');
    expect(useSessionWorktreeStore.getState().availableWorktreesByProject.get('/repo')?.[0]?.path).toBe('/repo/b');
  });
});

describe('working directory across a runtime switch', () => {
  const workOn = (directory: string) => {
    useDirectoryStore.setState({ currentDirectory: directory, homeDirectory: '/Users/me', isHomeReady: true });
    hostFilesystem.setDirectory(directory);
  };
  const switchRuntime = (from: string, to: string) => {
    useSessionUIStore.getState().prepareForRuntimeSwitch(from);
    useSessionUIStore.getState().restoreForRuntimeSwitch(to, from);
  };
  const UNKNOWN = { currentDirectory: '/', homeDirectory: '/', isHomeReady: false };

  test('a directory used on one host is not carried into a host that remembers nothing', () => {
    workOn('/Users/me/switch-a');
    switchRuntime('host:switch-a', 'host:switch-b');

    expect(useDirectoryStore.getState()).toMatchObject(UNKNOWN);
    expect(hostFilesystem.getDirectory()).toBeUndefined();

    // Leaving the second host before it named its home records nothing for it,
    // and the first host gets its own directory back.
    switchRuntime('host:switch-b', 'host:switch-a');
    expect(useDirectoryStore.getState().currentDirectory).toBe('/Users/me/switch-a');

    switchRuntime('host:switch-a', 'host:switch-b');
    expect(useDirectoryStore.getState()).toMatchObject(UNKNOWN);
  });

  test('a host whose home lookup failed still keeps and returns its own directory', () => {
    workOn('/home/f/project');
    switchRuntime('host:switch-f', 'host:switch-g');
    switchRuntime('host:switch-g', 'host:switch-f');
    // Back on the first host, which no longer answers: the directory is
    // restored, the home is not known.
    useDirectoryStore.setState({ homeDirectory: '/', isHomeReady: false });
    expect(useDirectoryStore.getState().currentDirectory).toBe('/home/f/project');

    switchRuntime('host:switch-f', 'host:switch-h');
    expect(useDirectoryStore.getState()).toMatchObject(UNKNOWN);
    expect(hostFilesystem.getDirectory()).toBeUndefined();

    switchRuntime('host:switch-h', 'host:switch-f');
    expect(useDirectoryStore.getState().currentDirectory).toBe('/home/f/project');
  });

  test('a disconnect in between does not carry the directory to the next host', () => {
    workOn('/Users/me/switch-c');
    switchRuntime('host:switch-c', 'mobile-disconnected');
    expect(useDirectoryStore.getState()).toMatchObject(UNKNOWN);

    switchRuntime('mobile-disconnected', 'host:switch-d');
    expect(useDirectoryStore.getState()).toMatchObject(UNKNOWN);

    // Reconnecting to the host that was dropped brings its directory back.
    switchRuntime('host:switch-d', 'mobile-disconnected');
    switchRuntime('mobile-disconnected', 'host:switch-c');
    expect(useDirectoryStore.getState().currentDirectory).toBe('/Users/me/switch-c');
  });

  test('the directory this window started with stays for the first host it connects to', () => {
    // A cold launch that connects through a switch: no host was left behind.
    workOn('/Users/me/boot-directory');
    switchRuntime('mobile-disconnected', 'host:switch-e');

    expect(useDirectoryStore.getState()).toMatchObject({ currentDirectory: '/Users/me/boot-directory', isHomeReady: true });
  });

  test('a credential change on the same host leaves the directory alone', () => {
    workOn('/Users/me/same-host');
    switchRuntime('host:switch-i', 'host:switch-i');
    expect(useDirectoryStore.getState().currentDirectory).toBe('/Users/me/same-host');

    useDirectoryStore.setState(UNKNOWN);
    switchRuntime('host:switch-j', 'host:switch-j');
    expect(useDirectoryStore.getState()).toMatchObject(UNKNOWN);
  });
});
