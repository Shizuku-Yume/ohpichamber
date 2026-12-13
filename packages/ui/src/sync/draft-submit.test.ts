import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import type { Session } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import { ensureChatsRootDirectory } from '@/lib/chatDirectories';
import { hostFilesystem } from '@/lib/host-filesystem';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import * as ohpichamberConfig from '@/lib/ohpichamberConfig';
import { useConfigStore } from '@/stores/useConfigStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useSelectionStore } from '@/sync/selection-store';
import { useInputStore } from './input-store';
import { ChildStoreManager } from './child-store';
import { createSyncActionDeps, installSyncActionDepsForTests } from './sync-runtime-registry';
import { useSessionUIStore } from './session-ui-store';
import { submitSessionMessage } from './draft-submit';
import { nativeSnapshot } from './session-message-loader-test-fixtures';

const originalRuntime = getRuntimeKey();
const originalBase = getRuntimeApiBaseUrl();
const originalUI = useSessionUIStore.getState();
const originalConfig = useConfigStore.getState();
const originalDirectory = useDirectoryStore.getState();
const originalGlobal = useGlobalSessionsStore.getState();
const originalProjects = useProjectsStore.getState();
const originalSelection = useSelectionStore.getState();
const originalInput = useInputStore.getState();
let manager: ChildStoreManager;
let releaseActionDeps: (() => void) | null = null;
let runtimeNumber = 0;

const nativeSession = (sessionId: string, workspaceId = 'workspace-draft-submit'): Session => ({
    ...nativeSnapshot(sessionId, []).session,
    projectId: 'project-1',
    workspaceId,
    metadata: null,
    metadataRevision: '0',
    archiveRevision: '0',
});

const optimisticOps: Array<{ kind: 'add' | 'remove'; sessionId: string; messageId: string }> = [];

beforeEach(async () => {
    switchRuntimeEndpoint({ apiBaseUrl: 'https://draft-submit.test', runtimeKey: `draft-submit-${++runtimeNumber}` });
    optimisticOps.length = 0;
    useGlobalSessionsStore.getState().resetForRuntimeSwitch();
    useProjectsStore.setState({ projects: [{ id: 'project-1', path: '/repo' }], activeProjectId: 'project-1' });
    useSelectionStore.setState({
        sessionModelSelections: new Map(), sessionAgentSelections: new Map(),
        sessionFollowedAgents: new Map(), sessionFollowedModels: new Map(),
        sessionAgentModelSelections: new Map(), agentModelVariantSelections: new Map(), lastUsedProvider: null,
    });
    useConfigStore.setState({
        currentAgentName: 'agent-default', currentProviderId: 'provider', currentModelId: 'model',
        currentVariantSelection: { override: undefined, inherited: 'high' },
        selectionSource: 'auto', agentSelectionSource: 'auto',
        isConnected: true, hasEverConnected: true,
    });
    useDirectoryStore.setState({ currentDirectory: '/repo', directoryHistory: [], historyIndex: -1, homeDirectory: '/home/test', isHomeReady: true });
    useInputStore.setState({ attachedFiles: [], attachmentDraftKey: null, attachmentDrafts: new Map() });
    useSessionUIStore.setState({
        currentSessionId: null, currentSessionDirectory: null, materializedDraftSessionId: null,
        newSessionDraft: { draftId: 0, open: false, directoryOverride: null, parentID: null, target: 'chat' },
        error: null,
    });
    manager = new ChildStoreManager();
    const deps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores: manager, messageLoader: null, getDirectory: () => '/repo' });
    deps.defaultDirectory = '/repo';
    deps.optimisticAdd = (input) => { optimisticOps.push({ kind: 'add', sessionId: input.sessionId, messageId: input.message.messageId }); };
    deps.optimisticRemove = (input) => { optimisticOps.push({ kind: 'remove', sessionId: input.sessionId, messageId: input.messageId }); };
    releaseActionDeps = installSyncActionDepsForTests(deps);
    spyOn(useConfigStore.getState(), 'activateDirectory').mockResolvedValue(undefined);
    spyOn(useConfigStore.getState(), 'applyDefaultModelAgentSelection').mockImplementation(() => undefined);
    spyOn(hostFilesystem, 'getFilesystemHomeInfo').mockResolvedValue({ home: '/home/test' });
    spyOn(hostFilesystem, 'createDirectory').mockImplementation(async path => ({ success: true, path }));
    spyOn(hostFilesystem, 'getDirectoryAvailability').mockResolvedValue('available');
    spyOn(hostFilesystem, 'getDirectory').mockReturnValue(undefined);
    spyOn(hostFilesystem, 'setDirectory').mockImplementation(() => undefined);
    spyOn(ohpichamberConfig, 'getWorktreeSetupWaitEnabled').mockResolvedValue(false);
    await ensureChatsRootDirectory();
    spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input);
        if (url.includes('/auth/url-token')) return Response.json({ token: 'draft-submit-token', expiresAt: 999 });
        if (url.includes('/api/session-knowledge')) return Response.json({ text: '', signature: '' });
        if (url.includes('/api/fs/delete')) return Response.json({ success: true });
        throw new Error(`Unexpected network request: ${url}`);
    });
    spyOn(canonicalClient, 'resolveWorkspace').mockResolvedValue({ workspaceId: 'workspace-draft-submit', projectId: 'project-1', name: 'Repo', displayPath: '/repo' });
    spyOn(canonicalClient, 'createSession').mockImplementation(async request => {
        return { session: nativeSession('ses_draft_submit', request.workspaceId) };
    });
    // SAFETY: only the resolved value's presence matters to the flow; the full prepared-session shape is never read in these tests.
    spyOn(canonicalClient, 'prepareSession').mockResolvedValue({ sessionId: 'prepared-1' } as never);
    // SAFETY: discard resolves void in the real client; the assertion only satisfies the mock's wider return type.
    spyOn(canonicalClient, 'discardPreparedSession').mockResolvedValue(undefined as never);
    // SAFETY: the mode acknowledgement is not inspected by the send path; the minimal shape stands in for the full union.
    spyOn(canonicalClient, 'setMode').mockResolvedValue({ type: 'mode.set', mode: { kind: 'main' } } as never);
    // SAFETY: the goal acknowledgement is not inspected by the send path; the minimal shape stands in for the full union.
    spyOn(canonicalClient, 'goal').mockResolvedValue({ type: 'goal', mode: { kind: 'goal', status: 'active', objective: 'x', tokenBudget: null, tokensUsed: 0 } } as never);
    spyOn(canonicalClient, 'createRun').mockImplementation(async (sessionId) => {
        return { run: { runId: 'run-1', sessionId, status: 'running', origin: 'host', createdAt: Date.now() } };
    });
});

afterEach(() => {
    releaseActionDeps?.();
    releaseActionDeps = null;
    manager.disposeAll();
    mock.restore();
    useSessionUIStore.setState(originalUI);
    useConfigStore.setState(originalConfig);
    useDirectoryStore.setState(originalDirectory);
    useGlobalSessionsStore.setState(originalGlobal);
    useProjectsStore.setState(originalProjects);
    useSelectionStore.setState(originalSelection);
    useInputStore.setState(originalInput);
    switchRuntimeEndpoint({ apiBaseUrl: originalBase, runtimeKey: originalRuntime });
});

const openChatDraft = () => {
    useSessionUIStore.getState().openNewSessionDraft({ target: 'chat' });
    return useSessionUIStore.getState().newSessionDraft;
};

type SendAttachments = Parameters<typeof submitSessionMessage>[4];
type SendOptions = NonNullable<Parameters<typeof submitSessionMessage>[9]>;
const send = (options?: SendOptions, attachments?: SendAttachments) =>
    submitSessionMessage('Ship it', 'provider', 'model', null, attachments, undefined, undefined, undefined, 'normal', options);

const echoState = () => {
    const added = optimisticOps.filter((entry) => entry.kind === 'add');
    return added.map((entry) => ({
        ...entry,
        removed: optimisticOps.some((other) => other.kind === 'remove' && other.messageId === entry.messageId),
    }));
};

const composerAttachment = (id: string) => ({
    id,
    file: new File(['bytes'], `${id}.txt`, { type: 'text/plain' }),
    dataUrl: 'data:text/plain;base64,Ynl0ZXM=',
    mimeType: 'text/plain',
    filename: `${id}.txt`,
    size: 5,
    source: 'local' as const,
});

describe('draft submit navigation', () => {
    test('a session selected during chat directory preparation stays open while the draft sends once', async () => {
        const preparing = Promise.withResolvers<string>();
        const resume = Promise.withResolvers<void>();
        spyOn(hostFilesystem, 'createDirectory').mockImplementation(async path => {
            preparing.resolve(path);
            await resume.promise;
            return { success: true, path };
        });

        const draft = openChatDraft();
        const receipt = mock(() => undefined);
        const sending = send({ onSessionCreated: receipt });
        const directory = await preparing.promise;
        expect(useSessionUIStore.getState().currentSessionId).toBe(`draft_${draft.draftId}`);
        expect(canonicalClient.createSession).not.toHaveBeenCalled();
        useSessionUIStore.getState().setCurrentSession('ses_user_clicked', '/repo');
        resume.resolve();
        await sending;

        expect(canonicalClient.createSession).toHaveBeenCalledTimes(1);
        expect(receipt).toHaveBeenCalledTimes(1);
        expect(receipt).toHaveBeenCalledWith({ sessionId: 'ses_draft_submit', directory });
        expect(canonicalClient.createRun).toHaveBeenCalledTimes(1);
        expect(canonicalClient.createRun).toHaveBeenCalledWith('ses_draft_submit',
            expect.objectContaining({ input: expect.objectContaining({ text: 'Ship it' }) }), expect.any(String));
        expect(echoState().find(echo => echo.sessionId === `draft_${draft.draftId}`)?.removed).toBe(true);
        const state = useSessionUIStore.getState();
        expect(state.currentSessionId).toBe('ses_user_clicked');
        expect(state.currentSessionDirectory).toBe('/repo');
        expect(state.materializedDraftSessionId).toBeNull();
    });

    test('a draft captured before switching sessions sends in the background without selecting its echo', async () => {
        const draftSnapshot = openChatDraft();
        useSessionUIStore.getState().setCurrentSession('ses_user_clicked', '/repo');

        const sending = send({ draftSnapshot, draftSelectionSessionId: null });
        const selectionDuringSend = useSessionUIStore.getState().currentSessionId;
        await sending;

        expect(selectionDuringSend).toBe('ses_user_clicked');
        expect(canonicalClient.createSession).toHaveBeenCalledTimes(1);
        expect(canonicalClient.createRun).toHaveBeenCalledTimes(1);
        expect(canonicalClient.createRun).toHaveBeenCalledWith('ses_draft_submit', expect.anything(), expect.any(String));
        expect(useSessionUIStore.getState().currentSessionId).toBe('ses_user_clicked');
        expect(useSessionUIStore.getState().newSessionDraft.open).toBe(false);
    });

    test('a failed background send does not reopen its draft over the selected session', async () => {
        const draftSnapshot = openChatDraft();
        useSessionUIStore.getState().setCurrentSession('ses_user_clicked', '/repo');
        spyOn(canonicalClient, 'createRun').mockRejectedValue(new Error('Prompt refused'));

        await expect(send({ draftSnapshot, draftSelectionSessionId: null })).rejects.toThrow('Prompt refused');

        expect(useSessionUIStore.getState().currentSessionId).toBe('ses_user_clicked');
        expect(useSessionUIStore.getState().newSessionDraft.open).toBe(false);
    });

    test('a newer draft with the same null selection is not replaced by a delayed submission', async () => {
        const draftSnapshot = openChatDraft();
        const next = openChatDraft();
        await send({ draftSnapshot, draftSelectionSessionId: null });
        expect(useSessionUIStore.getState().currentSessionId).toBeNull();
        expect(useSessionUIStore.getState().newSessionDraft).toEqual(next);
    });

    test('the submitted draft echo gives way to its session when the user stays', async () => {
        const draft = openChatDraft();
        const sending = send();
        expect(useSessionUIStore.getState().currentSessionId).toBe(`draft_${draft.draftId}`);
        await sending;
        const state = useSessionUIStore.getState();
        expect(state.currentSessionId).toBe('ses_draft_submit');
        expect(state.materializedDraftSessionId).toBe('ses_draft_submit');
    });

    test('finishing an earlier submission leaves a newer draft open', async () => {
        openChatDraft();
        const sending = send();
        const next = openChatDraft();
        await sending;
        expect(useSessionUIStore.getState().currentSessionId).toBeNull();
        expect(useSessionUIStore.getState().newSessionDraft).toEqual(next);
    });
});

describe('draft submit rollback', () => {
    test('when session creation fails after the optimistic echo, the echo, the fake draft session selection and the attachments are rolled back and the draft text is kept', async () => {
        const draft = openChatDraft();
        const files = [composerAttachment('a-1'), composerAttachment('a-2')];
        useInputStore.getState().setAttachedFiles(files, null);
        spyOn(canonicalClient, 'createSession').mockRejectedValue(new Error('Admission refused'));

        await expect(send(undefined, files)).rejects.toThrow();

        const state = useSessionUIStore.getState();
        expect(state.currentSessionId).not.toBe(`draft_${draft.draftId}`);
        expect(state.currentSessionId).toBeNull();
        expect(state.newSessionDraft.open).toBe(true);
        expect(state.newSessionDraft.draftId).toBe(draft.draftId);
        const echoes = echoState();
        expect(echoes.length).toBeGreaterThan(0);
        for (const echo of echoes) {
            expect(echo.removed).toBe(true);
        }
        expect(useInputStore.getState().attachedFiles.map((file) => file.id)).toEqual(['a-1', 'a-2']);
    });

    test('when the first send fails after the draft session was created, the draft is restored so the typed text and attachments survive', async () => {
        const draft = openChatDraft();
        const files = [composerAttachment('b-1')];
        useInputStore.getState().setAttachedFiles(files, null);
        spyOn(canonicalClient, 'createRun').mockRejectedValue(new Error('definite transport failure'));

        await expect(send(undefined, files)).rejects.toThrow();

        const state = useSessionUIStore.getState();
        expect(state.newSessionDraft.open).toBe(true);
        expect(state.newSessionDraft.draftId).toBe(draft.draftId);
        expect(state.currentSessionId).not.toBe(`draft_${draft.draftId}`);
        for (const echo of echoState()) {
            expect(echo.removed).toBe(true);
        }
        expect(useInputStore.getState().attachedFiles.map((file) => file.id)).toEqual(['b-1']);
    });

    test('when mode application fails after creation, the draft is restored and the echo removed', async () => {
        const draft = openChatDraft();
        useSessionUIStore.getState().setDraftMode('plan');
        spyOn(canonicalClient, 'setMode').mockRejectedValue(new Error('The plan model role is unavailable'));

        await expect(send()).rejects.toThrow('The plan model role is unavailable');

        const state = useSessionUIStore.getState();
        expect(state.newSessionDraft.open).toBe(true);
        expect(state.newSessionDraft.draftId).toBe(draft.draftId);
        for (const echo of echoState()) {
            expect(echo.removed).toBe(true);
        }
    });

    test('when attachment admission fails after creation, the draft is restored and the composer attachments survive', async () => {
        const draft = openChatDraft();
        const files = [composerAttachment('c-1')];
        useInputStore.getState().setAttachedFiles(files, null);
        spyOn(canonicalClient, 'uploadAttachment').mockRejectedValue(new Error('upload failed'));

        await expect(send(undefined, files)).rejects.toThrow();

        const state = useSessionUIStore.getState();
        expect(state.newSessionDraft.open).toBe(true);
        expect(state.newSessionDraft.draftId).toBe(draft.draftId);
        for (const echo of echoState()) {
            expect(echo.removed).toBe(true);
        }
        expect(useInputStore.getState().attachedFiles.map((file) => file.id)).toEqual(['c-1']);
    });

    test('when the user navigates to another session while creation is pending, a creation failure keeps their navigation target', async () => {
        useSessionUIStore.setState({
            currentSessionId: null,
            newSessionDraft: { draftId: 7, open: true, target: 'project', directoryOverride: '/repo', preserveDirectoryOverride: true, parentID: null },
        });
        const admission = Promise.withResolvers<never>();
        const startedSignal = Promise.withResolvers<void>();
        spyOn(canonicalClient, 'createSession').mockImplementation(() => {
            startedSignal.resolve();
            return admission.promise;
        });

        const sending = send();
        await startedSignal.promise;
        useSessionUIStore.getState().setCurrentSession('ses_user_clicked', '/repo');
        admission.reject(new Error('Admission refused'));
        await expect(sending).rejects.toThrow();

        const state = useSessionUIStore.getState();
        expect(state.currentSessionId).toBe('ses_user_clicked');
        expect(state.newSessionDraft.open).toBe(false);
        for (const echo of echoState()) {
            expect(echo.removed).toBe(true);
        }
    });
});
