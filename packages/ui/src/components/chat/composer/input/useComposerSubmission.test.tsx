import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { useComposerSendAvailability } from './useComposerSendAvailability';
import { SyncRuntimeContext, type SyncRuntime } from '@/sync/sync-runtime-context';
import { SessionMessageLoader } from '@/sync/session-message-loader';
import { nativeClient } from '@/sync/session-message-loader-test-fixtures';
import { installHarness } from '@/sync/session-ui-store-test-harness';
import type { AttachedFile } from '@/stores/types/sessionTypes';
import { attachmentsCitedIn } from '@/lib/attachmentIdentity';
import { composerRecoveryMailbox } from './handleComposerSendFailure';
import { AmbiguousSendAdoptedError } from '@/sync/session-send-actions';
import { createContextPart } from '@/lib/messages/contextParts';
import { useComposerSubmission } from './useComposerSubmission';
import { useComposerDraft, type ComposerDraftControls } from '../state/useComposerDraft';
import { createComposerText } from '../state/composerText';
import { sanitizeAttachmentsForSend } from './useComposerMentionAttachments';
import { useInputStore } from '@/sync/input-store';
import { useConfigStore } from '@/stores/useConfigStore';
import { useAuthSessionStore } from '@/lib/runtime-auth-expiry';
import { useCommandsStore } from '@/stores/useCommandsStore';
import type { NewSessionDraftState } from '@/sync/draft-session-state';
import { useSelectionStore } from '@/sync/selection-store';
import { useSessionUIStore } from '@/sync/session-ui-store';
import * as draftSubmit from '@/sync/draft-submit';
import { ChildStoreManager } from '@/sync/child-store';
import { createSyncActionDeps, installSyncActionDepsForTests, type SyncActionDeps } from '@/sync/sync-runtime-registry';
import { getRuntimeKey, getRuntimeSwitchRevision } from '@/lib/runtime-switch';
import { reconcileInterruptedSend, resetSendReconciliationForTests } from '@/sync/send-reconciliation';
import { registerWorkspaceDirectory, resetWorkspaceDirectories } from '@/stores/globalSessions';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { canonicalClient, CanonicalApiError } from '@/api/canonicalClient';
import { toast } from '@/components/ui';
import * as workspaceAttachments from '@/lib/workspace-attachments';
import { createChatDraftIdentity, writeChatDraft, type ChatDraftIdentity } from '@/lib/chatDraftPersistence';
import { getDeferredSafeStorage } from '@/stores/utils/safeStorage';
import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import type { RuntimeAPIs } from '@/lib/api/types';
import type { ProblemCode, PromptReceiptResult, Session, SessionSnapshot } from '@ohpichamber/agent-contract';

const draftIdentity = () => {
    const identity = createChatDraftIdentity('host', '/repo', 'session-1');
    if (!identity) throw new Error('chat draft identity missing');
    return identity;
};

const canonicalProblem = (code: ProblemCode, status: number): ConstructorParameters<typeof CanonicalApiError>[0] => ({
    type: 'about:blank',
    title: code,
    status,
    detail: `problem ${code}`,
    code,
    retryable: false,
});

const sourceSession: Session = {
    sessionId: 'session-1',
    projectId: 'proj-1',
    workspaceId: 'ws-1',
    displayPath: '/repo',
    rootSessionId: 'session-1',
    createdAt: 1,
    updatedAt: 1,
    epoch: 'epoch-1',
    headSequence: '0',
    runtimeStatus: 'idle',
    activeRunId: null,
    mode: { kind: 'main' },
    title: 'Source',
    metadata: {},
    metadataRevision: '1',
    archiveRevision: '0',
};

const forkedSession: Session = {
    ...sourceSession,
    sessionId: 'session-fork',
    rootSessionId: 'session-fork',
    title: 'Forked',
};

const snapshotWithTurn = (completed: boolean): SessionSnapshot => ({
    session: sourceSession,
    cursor: 'epoch-1:0',
    branch: { branchId: 'branch-1', branchVersion: '1', leafMessageId: completed ? 'msg-a' : null },
    window: {
        firstTurnId: completed ? 'turn-1' : null,
        lastTurnId: completed ? 'turn-1' : null,
        firstMessageId: completed ? 'msg-a' : null,
        lastMessageId: completed ? 'msg-a' : null,
        hasEarlier: false,
    },
    turns: completed ? [{
        turnId: 'turn-1',
        sessionId: 'session-1',
        runId: 'run-1',
        status: 'completed',
        userMessageId: 'msg-u',
        assistantMessageIds: ['msg-a'],
        startedAt: 1,
    }] : [],
    messages: completed ? [{
        messageId: 'msg-a',
        turnId: 'turn-1',
        sessionId: 'session-1',
        role: 'assistant',
        createdAt: 2,
        parts: [{ partId: 'p1', type: 'text', content: 'done' }],
    }] : [],
    activeRun: null,
    approvals: [],
    questions: [],
    requestRecovery: { pendingSet: 'replace', priorEpochs: 'expired' },
});

describe('useComposerSubmission draft retention', () => {
    let windowInstance: Window;
    let root: Root;
    let host: HTMLDivElement;
    let handleSubmit: (() => Promise<void>) | null;
    let draftText: string;
    let isMobileMode: boolean;
    let nullIdentityMode: boolean;
    const confirmedMentionsRef = { current: new Set<string>() };
    const currentChatDraftIdentityRef: React.MutableRefObject<ChatDraftIdentity | null> = { current: draftIdentity() };
    let setMessageCalls: string[];
    let persistCalls: Array<{ identity: ChatDraftIdentity | null; text: string }>;
    let restoreDraftCalls: Array<{ target: ChatDraftIdentity | null; draft: string }>;
    let chatDraftIdentityOverride: ChatDraftIdentity | null | undefined;
    let currentSessionIdOverride: string | null | undefined;
    let sendMessageImpl: draftSubmit.SubmitSessionMessage | undefined;
    let sync: SyncRuntime;
    let availability: ReturnType<typeof useComposerSendAvailability>;
    let prepareDocuments: Parameters<typeof useComposerSubmission>[0]['mentionAttachments']['prepareDocumentMentions'];
    let waitForIntake: () => Promise<boolean>;
    let focusCalls: number;
    let newSessionDraftOpenOverride: boolean;
    let newSessionDraftOverride: NewSessionDraftState | null;
    let historyResets: number;
    let expandedCalls: boolean[];
    let blurCalls: number;
    let infoToasts: string[];
    let errorToasts: string[];
    let manager: ChildStoreManager | null = null;
    let testDeps: SyncActionDeps | null = null;
    let releaseActionDeps: (() => void) | null = null;
    const originalUI = useSessionUIStore.getState();
    const originalGlobal = useGlobalSessionsStore.getState();
    const previousGlobals = new Map<string, PropertyDescriptor | undefined>();
    const spies: Array<{ mockRestore: () => void }> = [];

    const spy = <T extends object, K extends keyof T>(obj: T, key: K, impl: T[K]) => {
        // SAFETY: spyOn's implementation parameter is contravariant in the method's own type; the impl matches T[K].
        const handle = spyOn(obj, key).mockImplementation(impl as never);
        spies.push(handle);
        return handle;
    };

    const editor = {
        getValue: () => draftText,
        getSelection: () => ({ start: draftText.length, end: draftText.length }),
        replaceRange: () => undefined,
        insertText: () => undefined,
        focus: () => { focusCalls += 1; },
        blur: () => { blurCalls += 1; },
        setSelection: () => undefined,
    };

    const Harness = () => {
        const files = useInputStore.getState().attachedFiles;
        const sessionId = currentSessionIdOverride === undefined ? 'session-1' : currentSessionIdOverride;
        // SAFETY: the harness supplies only the controls read on the submission and availability paths.
        const dependencies: Omit<Parameters<typeof useComposerSubmission>[0], 'sendAvailability'> = {
            i18n: { t: (key: string) => key } as never,
            attachmentWork: { waitForPendingAttachments: waitForIntake },
            largePasteState: { largeTextPasteOffer: null } as never,
            sendHandlers: { handleSubmitRef: { current: async () => undefined } } as never,
            draftText: {
                setMessage: (text: string) => {
                    setMessageCalls.push(text);
                    draftText = text;
                },
                confirmedMentionsRef,
                composerText: { get: () => draftText },
                currentChatDraftIdentityRef,
            } as never,
            historySearchState: { setPromptHistorySearch: () => undefined } as never,
            editorState: { composerRef: { current: editor } } as never,
            column: { openTimelineDialog: () => undefined } as never,
            sending: { sendMessage: sendMessageImpl ?? (async () => undefined) },
            inlineContext: {
                isMobileCommentOpen: () => false, hasDrafts: false,
                attachmentsToSend: (text: string) => attachmentsCitedIn(text, files),
                inlineDraftTarget: null, consumeDrafts: () => [],
            } as never,
            sessionScope: {
                isBtwActive: false, currentSessionId: sessionId,
                btwPanel: { pending: false },
                newSessionDraftOpen: newSessionDraftOpenOverride, newSessionDraft: newSessionDraftOverride,
                btwDirectory: null,
                currentSessionDirectoryForSync: '/repo', currentDirectory: '/repo',
                attachedFiles: files, inputMode: 'normal', btwSessionId: null,
                activeRuntimeKey: 'host',
                chatDraftIdentity: nullIdentityMode ? null : (chatDraftIdentityOverride !== undefined ? chatDraftIdentityOverride : draftIdentity()),
                immediateBtwSubmitRef: { current: null },
                sendHeldByMissingFolder: () => false,
                setReviewDialogOpen: () => undefined,
                consumePendingSyntheticParts: useInputStore.getState().consumePendingSyntheticParts,
                projectActionsRef: { current: null },
                clearAttachedFiles: useInputStore.getState().clearAttachedFiles,
                btwComposerSessionId: null,
                sessionFolder: null,
            } as never,
            parallelRun: { parallel: { isActive: false, runCount: 0, launch: async () => undefined } } as never,
            sessionLifecycle: { sessionPhase: 'idle', autoReviewRunning: false } as never,
            queueState: { messageQueueTarget: null } as never,
            selection: {
                currentProviderId: 'p', currentModelId: 'm', currentAgentName: null, currentVariant: null,
                mailboxTarget: null, configuredReasoningEffort: null, persistedThinkingLevel: null,
                reasoningEffortForModel: () => null,
            } as never,
            language: {
                readSessionMentionsBeforeSend: async () => true,
                availableSkills: [], linkedReferences: [],
                referenceLinksIn: () => [], sessionMentionsIn: () => [],
                loadCommands: async () => true,
            } as never,
            preferences: { isMobile: isMobileMode } as never,
            expansion: { setExpandedInput: (expanded: boolean) => { expandedCalls.push(expanded); } } as never,
            runtime: { runtimeFiles: null } as never,
            draftHistory: {
                handoffDraft: () => undefined,
                restoreDraft: (target: ReturnType<typeof draftIdentity> | null, draft: string, mentions: Set<string>) => {
                    restoreDraftCalls.push({ target, draft });
                    const merged = draftText && draftText !== draft ? `${draftText}\n\n${draft}` : draft;
                    confirmedMentionsRef.current = new Set([...confirmedMentionsRef.current, ...mentions]);
                    setMessageCalls.push(merged);
                    draftText = merged;
                },
                persistDraftImmediately: (identity: ChatDraftIdentity | null, text: string) => {
                    persistCalls.push({ identity, text });
                },
                messageHistory: { older: () => null, newer: () => null, reset: () => { historyResets += 1; } },
                migrateDraft: () => undefined,
            } as never,
            queueActions: { handleQueueMessage: async () => undefined } as never,
            props: { scrollToBottom: () => undefined } as never,
            mentionAttachments: {
                sanitizeAttachmentsForSend,
                prepareReadOnSendMentions: async () => [], mentionableAgents: [],
                extractInlineFileMentions: (text: string) => ({ sanitizedText: text, attachments: [] }),
                prepareDocumentMentions: prepareDocuments,
            } as never,
            referenceDrafts: { updateLinkedReferencesFor: () => undefined } as never,
        };
        availability = useComposerSendAvailability({
            ...dependencies, draftText: { ...dependencies.draftText, hasText: Boolean(draftText) }, queueState: { queuedMessages: [] },
        });
        handleSubmit = useComposerSubmission({ ...dependencies, sendAvailability: availability }).handleSubmit;
        return null;
    };

    const unavailable = (): never => { throw new Error('control command tests must not call runtime APIs'); };
    const runtime: RuntimeAPIs = {
        runtime: { platform: 'web', isDesktop: false },
        get terminal() { return unavailable(); }, get git() { return unavailable(); },
        get files() {
            // SAFETY: the hook never touches file APIs on the control path; any
            // accidental call throws through `unavailable`.
            return { listDirectory: unavailable, search: unavailable, createDirectory: unavailable } as RuntimeAPIs['files'];
        },
        get settings() { return unavailable(); },
        get permissions() { return unavailable(); }, get notifications() { return unavailable(); },
        get sourceControl() { return unavailable(); },
    };

    const mount = async () => {
        await act(async () => {
            root.render(
                <RuntimeAPIContext.Provider value={runtime}>
                    <SyncRuntimeContext.Provider value={sync}><Harness /></SyncRuntimeContext.Provider>
                </RuntimeAPIContext.Provider>,
            );
        });
    };

    beforeEach(async () => {
        windowInstance = new Window();
        const globalOverrides = {
            window: windowInstance, CustomEvent: windowInstance.CustomEvent,
            document: windowInstance.document,
            localStorage: windowInstance.localStorage,
            IS_REACT_ACT_ENVIRONMENT: true,
        };
        for (const [key, value] of Object.entries(globalOverrides)) {
            previousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
        }
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        handleSubmit = null;
        draftText = '/compact';
        isMobileMode = false;
        nullIdentityMode = false;
        confirmedMentionsRef.current = new Set(['src/app.ts']);
        currentChatDraftIdentityRef.current = draftIdentity();
        setMessageCalls = [];
        persistCalls = [];
        restoreDraftCalls = [];
        chatDraftIdentityOverride = undefined;
        currentSessionIdOverride = undefined;
        sendMessageImpl = undefined;
        newSessionDraftOpenOverride = false;
        newSessionDraftOverride = null;
        historyResets = 0;
        expandedCalls = [];
        blurCalls = 0;
        focusCalls = 0;
        prepareDocuments = async () => ({ status: 'ready', prepared: new Map() });
        waitForIntake = async () => false;
        const childStores = new ChildStoreManager();
        const client = nativeClient();
        const runtimeKey = getRuntimeKey();
        sync = { childStores, client, runtimeKey, messageLoader: new SessionMessageLoader(childStores, { client, runtimeKey }),
            currentDirectory: { get: () => '/repo', subscribe: () => () => undefined } };
        infoToasts = [];
        errorToasts = [];
        useInputStore.setState({ attachedFiles: [], attachmentDraftKey: null, attachmentDrafts: new Map(), pendingComposerRestore: null, pendingSyntheticParts: null, pinnedSyntheticParts: new Map() });
        useConfigStore.setState({ isConnected: true });
        useAuthSessionStore.setState({ state: 'ok' });
        useCommandsStore.setState({
            catalogsByDirectory: {
                '/repo': {
                    workspaceId: 'ws-1',
                    revision: '1',
                    commands: [],
                    builtinCommands: ['context', 'compact'],
                },
            },
        });
        getDeferredSafeStorage().removeItem('ohpichamber.chatDrafts.v2');
        useInputStore.getState().selectAttachmentDraft(draftIdentity());
        spy(toast, 'info', (message: string | React.ReactNode) => { infoToasts.push(String(message)); return 0; });
        spy(toast, 'error', (message: string | React.ReactNode) => { errorToasts.push(String(message)); return 0; });
        await mount();
    });

    afterEach(async () => {
        await act(async () => { root.unmount(); });
        host.remove();
        sync.childStores.disposeAll();
        releaseActionDeps?.();
        releaseActionDeps = null;
        manager?.disposeAll();
        manager = null;
        resetWorkspaceDirectories();
        resetSendReconciliationForTests();
        useSessionUIStore.setState(originalUI);
        useGlobalSessionsStore.setState(originalGlobal);
        while (spies.length > 0) spies.pop()?.mockRestore();
        for (const [key, descriptor] of previousGlobals) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
        previousGlobals.clear();
    });

    const submit = async () => {
        if (!handleSubmit) throw new Error('submission harness not mounted');
        const submitFn = handleSubmit;
        await act(async () => {
            await submitFn();
        });
    };

    test('a rejected /compact keeps its text, mentions, and persisted draft while showing the error', async () => {
        spy(canonicalClient, 'compactSession', async () => {
            throw new CanonicalApiError(canonicalProblem('INVALID_REQUEST', 422));
        });
        await submit();
        expect(draftText).toBe('/compact');
        expect([...confirmedMentionsRef.current]).toEqual(['src/app.ts']);
        expect(setMessageCalls).toEqual([]);
        expect(persistCalls).toEqual([]);
        expect(historyResets).toBe(0);
        expect(expandedCalls).toEqual([]);
        expect(errorToasts).toEqual(['problem INVALID_REQUEST']);
        expect(infoToasts).toEqual([]);
    });

    test('SESSION_TOO_SMALL refusal keeps /compact in the composer and shows the info notice', async () => {
        spy(canonicalClient, 'compactSession', async () => {
            throw new CanonicalApiError(canonicalProblem('SESSION_TOO_SMALL', 422));
        });
        await submit();
        expect(draftText).toBe('/compact');
        expect([...confirmedMentionsRef.current]).toEqual(['src/app.ts']);
        expect(setMessageCalls).toEqual([]);
        expect(persistCalls).toEqual([]);
        expect(expandedCalls).toEqual([]);
        expect(infoToasts).toEqual(['chat.chatInput.toast.compactNotNeeded']);
        expect(errorToasts).toEqual([]);
    });

    test('text typed while /compact is in flight survives its rejection without merge corruption', async () => {
        spy(canonicalClient, 'compactSession', async () => {
            draftText = '/compact\nadditional typing';
            throw new CanonicalApiError(canonicalProblem('INVALID_REQUEST', 422));
        });
        await submit();
        expect(draftText).toBe('/compact\nadditional typing');
        expect(setMessageCalls).toEqual([]);
        expect(errorToasts).toEqual(['problem INVALID_REQUEST']);
    });

    test('an accepted /compact clears composer text, mentions, persisted draft, and collapses mobile input', async () => {
        isMobileMode = true;
        await mount();
        spy(canonicalClient, 'compactSession', async () => ({
            type: 'compact',
            compactionId: 'compact-1',
            tokensBefore: 100,
            completedAt: 2,
        }));
        await submit();
        expect(draftText).toBe('');
        expect([...confirmedMentionsRef.current]).toEqual([]);
        expect(setMessageCalls).toEqual(['']);
        expect(persistCalls).toEqual([{ identity: draftIdentity(), text: '' }]);
        expect(historyResets).toBe(1);
        expect(expandedCalls).toEqual([false]);
        expect(blurCalls).toBe(1);
        expect(errorToasts).toEqual([]);
    });

    test('an accepted /compact with an unresolvable draft identity still clears the composer text', async () => {
        nullIdentityMode = true;
        await mount();
        currentChatDraftIdentityRef.current = null;
        useInputStore.getState().selectAttachmentDraft(null);
        spy(canonicalClient, 'compactSession', async () => ({
            type: 'compact',
            compactionId: 'compact-null',
            tokensBefore: 100,
            completedAt: 5,
        }));
        await submit();
        expect(draftText).toBe('');
        expect([...confirmedMentionsRef.current]).toEqual([]);
        expect(setMessageCalls).toEqual(['']);
        expect(historyResets).toBe(1);
        expect(errorToasts).toEqual([]);
    });

    test('a rejected builtin command keeps its text in the composer and shows the error', async () => {
        draftText = '/context';
        spy(canonicalClient, 'runBuiltinCommand', async () => {
            throw new CanonicalApiError(canonicalProblem('RUN_ACTIVE', 409));
        });
        await submit();
        expect(draftText).toBe('/context');
        expect(setMessageCalls).toEqual([]);
        expect(persistCalls).toEqual([]);
        expect(errorToasts).toEqual(['problem RUN_ACTIVE']);
        expect(infoToasts).toEqual([]);
    });

    test('an accepted builtin command shows its output notice and clears the composer', async () => {
        draftText = '/context';
        spy(canonicalClient, 'runBuiltinCommand', async () => ({
            type: 'command',
            output: 'Context window: 65536 tokens',
        }));
        await submit();
        expect(draftText).toBe('');
        expect(setMessageCalls).toEqual(['']);
        expect(persistCalls).toEqual([{ identity: draftIdentity(), text: '' }]);
        expect(infoToasts).toEqual(['Context window: 65536 tokens']);
        expect(errorToasts).toEqual([]);
    });

    const prepareForkStores = () => {
        resetWorkspaceDirectories();
        resetSendReconciliationForTests();
        registerWorkspaceDirectory('ws-1', '/repo');
        manager = new ChildStoreManager();
        const store = manager.ensureChild('/repo', { bootstrap: false });
        store.setState({ session: [sourceSession] });
        useGlobalSessionsStore.getState().upsertSessions([sourceSession]);
        testDeps = createSyncActionDeps({ runtimeKey: getRuntimeKey(), childStores: manager, messageLoader: null, getDirectory: () => '/repo' });
        testDeps.defaultDirectory = '/repo';
        releaseActionDeps?.();
        releaseActionDeps = installSyncActionDepsForTests(testDeps);
        spy(useSessionUIStore.getState(), 'setCurrentSession', (sessionId, hint) => {
            useSessionUIStore.setState({ currentSessionId: sessionId, currentSessionDirectory: hint ?? null });
        });
        spy(canonicalClient, 'getSessionMetadata', async (sessionId) => ({ sessionId, revision: '0', metadata: null }));
        spy(canonicalClient, 'patchSessionMetadata', async (sessionId) => ({ sessionId, revision: '1', metadata: {} }));
    };

    test('a /fork rejected with NothingToForkError keeps its text and shows the notice', async () => {
        draftText = '/fork';
        prepareForkStores();
        spy(canonicalClient, 'getSnapshot', async () => snapshotWithTurn(false));
        await submit();
        expect(draftText).toBe('/fork');
        expect(setMessageCalls).toEqual([]);
        expect(persistCalls).toEqual([]);
        expect(errorToasts).toEqual(['chat.chatInput.toast.forkNothingToFork']);
    });

    test('a /fork whose prompt send fails keeps its text in the composer and shows the error', async () => {
        draftText = '/fork try another approach';
        prepareForkStores();
        spy(canonicalClient, 'getSnapshot', async () => snapshotWithTurn(true));
        spy(canonicalClient, 'forkSession', async () => ({ session: forkedSession }));
        spy(draftSubmit, 'submitSessionMessage', async () => {
            throw new Error('send failed');
        });
        await submit();
        expect(draftText).toBe('/fork try another approach');
        expect(setMessageCalls).toEqual([]);
        expect(persistCalls).toEqual([]);
        expect(errorToasts).toEqual(['chat.chatInput.toast.forkSendFailed']);
    });

    test('an accepted /fork clears the composer', async () => {
        draftText = '/fork';
        prepareForkStores();
        spy(canonicalClient, 'getSnapshot', async () => snapshotWithTurn(true));
        spy(canonicalClient, 'forkSession', async () => ({ session: forkedSession }));
        await submit();
        expect(draftText).toBe('');
        expect(setMessageCalls).toEqual(['']);
        expect(persistCalls).toEqual([{ identity: draftIdentity(), text: '' }]);
        expect(errorToasts).toEqual([]);
    });

    test('an accepted control after switching sessions clears the submitted draft without wiping the new session', async () => {
        isMobileMode = true;
        await mount();
        const switchedIdentity = createChatDraftIdentity('host', '/repo', 'session-2');
        if (!switchedIdentity) throw new Error('switched draft identity missing');
        spy(canonicalClient, 'compactSession', async () => {
            currentChatDraftIdentityRef.current = switchedIdentity;
            draftText = 'new session draft';
            confirmedMentionsRef.current = new Set(['src/other.ts']);
            return { type: 'compact', compactionId: 'compact-2', tokensBefore: 50, completedAt: 3 };
        });
        await submit();
        expect(persistCalls).toEqual([{ identity: draftIdentity(), text: '' }]);
        expect(draftText).toBe('new session draft');
        expect([...confirmedMentionsRef.current]).toEqual(['src/other.ts']);
        expect(setMessageCalls).toEqual([]);
        expect(historyResets).toBe(0);
        expect(expandedCalls).toEqual([]);
        expect(blurCalls).toBe(0);
    });

    test('an accepted /compact preserves text typed in the same session while the control was in flight', async () => {
        isMobileMode = true;
        await mount();
        spy(canonicalClient, 'compactSession', async () => {
            draftText = 'follow up while compacting';
            return { type: 'compact', compactionId: 'compact-3', tokensBefore: 50, completedAt: 4 };
        });
        await submit();
        expect(draftText).toBe('follow up while compacting');
        expect([...confirmedMentionsRef.current]).toEqual(['src/app.ts']);
        expect(setMessageCalls).toEqual([]);
        expect(persistCalls).toEqual([]);
        expect(historyResets).toBe(0);
        expect(expandedCalls).toEqual([]);
        expect(blurCalls).toBe(0);
    });

    const file = (id: string): AttachedFile => ({
        id, file: new File(['a'], id), filename: id, dataUrl: 'data:text/plain;base64,YQ==',
        mimeType: 'text/plain', size: 1, source: 'local',
    });

    test('an ordinary send follows the native session unless the displayed model was picked', async () => {
        const selection = useSelectionStore.getState();
        selection.saveSessionModelSelection('session-1', 'p', 'm');
        const sends: Parameters<draftSubmit.SubmitSessionMessage>[] = [];
        sendMessageImpl = async (...args) => { sends.push(args); };
        draftText = 'follow the native selection';
        await mount();
        await submit();
        expect(sends[0]?.[3]).toBeNull();
        expect(sends[0]?.[9]?.keepSessionModel).toBe(true);
        selection.pickSessionModel('session-1', 'p', 'm');
        draftText = 'use my manual pick';
        await submit();
        expect(sends[1]?.[9]?.keepSessionModel).not.toBe(true);
        expect(sends[1]?.[9]?.settleModelPick).toBeDefined();
        sends[1]?.[9]?.settleModelPick?.();
        expect(selection.getSessionModelPick('session-1')).toBeNull();
    });

    test('an ordinary send preserves edits, mentions and files added while preparing a document', async () => {
        draftText = 'read [a]';
        const files = useInputStore.getState();
        files.setAttachedFiles([file('a')]);
        const sent: string[][] = [];
        sendMessageImpl = async (text, _provider, _model, _agent, attachments) => {
            sent.push([text, ...(attachments ?? []).map(f => f.id)]);
        };
        prepareDocuments = async () => {
            draftText = 'follow-up [b]';
            confirmedMentionsRef.current = new Set(['src/new.ts']);
            files.setAttachedFiles([...files.getAttachedFiles(), file('b')]);
            return { status: 'ready', prepared: new Map() };
        };
        await mount();
        await submit();
        expect(sent).toEqual([['read [a]', 'a']]);
        expect(files.getAttachedFiles().map(f => f.id)).toEqual(['b']);
        expect(draftText).toBe('follow-up [b]');
        expect([...confirmedMentionsRef.current]).toEqual(['src/new.ts']);
        expect(persistCalls).toEqual([]);
        expect(historyResets).toBe(0);
    });

    for (const mobile of [true, false]) {
        test('switching while preparing a send never clears or refocuses the next editor (mobile=' + mobile + ')', async () => {
            isMobileMode = mobile;
            draftText = 'send [a]';
            const files = useInputStore.getState();
            files.setAttachedFiles([file('a')]);
            prepareDocuments = async () => {
                currentChatDraftIdentityRef.current = createChatDraftIdentity('host', '/repo', 'session-2');
                files.selectAttachmentDraft(currentChatDraftIdentityRef.current);
                files.setAttachedFiles([file('b')]);
                draftText = 'new session [b]';
                confirmedMentionsRef.current = new Set(['new.ts']);
                return { status: 'ready', prepared: new Map() };
            };
            await mount();
            await submit();
            expect(draftText).toBe('new session [b]');
            expect([...confirmedMentionsRef.current]).toEqual(['new.ts']);
            expect(files.getAttachedFiles().map(f => f.id)).toEqual(['b']);
            expect(files.getAttachedFiles(draftIdentity())).toEqual([]);
            expect([focusCalls, blurCalls, historyResets]).toEqual([0, 0, 0]);
            expect(expandedCalls).toEqual([]);
        });
    }

    test('an edit saved before switching is not erased by the older send', async () => {
        draftText = 'send this';
        prepareDocuments = async () => {
            writeChatDraft(draftIdentity(), 'revised before switching', ['revised.ts']);
            currentChatDraftIdentityRef.current = createChatDraftIdentity('host', '/repo', 'session-2');
            draftText = 'other session draft';
            return { status: 'ready', prepared: new Map() };
        };
        await mount();
        await submit();
        expect(persistCalls).toEqual([]);
        expect(draftText).toBe('other session draft');
    });

    test('changing only confirmed mentions keeps the current editor intact', async () => {
        draftText = 'read @app.ts';
        prepareDocuments = async () => {
            confirmedMentionsRef.current.add('app.ts');
            return { status: 'ready', prepared: new Map() };
        };
        await mount();
        await submit();
        expect(draftText).toBe('read @app.ts');
        expect(confirmedMentionsRef.current.has('app.ts')).toBe(true);
        expect(persistCalls).toEqual([]);
    });

    test('a late send failure returns hidden references and attachments only to their owner', async () => {
        const owner = draftIdentity();
        const other = { ...owner, sessionId: 'session-2' };
        const store = useInputStore.getState();
        const hidden = createContextPart({ kind: 'session', sessionId: 'quoted', title: 'Quoted session' }, 'excerpt');
        draftText = 'original [a]';
        store.setAttachedFiles([file('a')], owner);
        store.setPendingSyntheticParts([{ ...hidden, synthetic: true }]);
        sendMessageImpl = async (...args) => {
            expect(args[6]).toContainEqual({ ...hidden, synthetic: true });
            currentChatDraftIdentityRef.current = other;
            store.selectAttachmentDraft(other);
            store.setAttachedFiles([file('b')], other);
            store.setPendingSyntheticParts([{ text: 'other hidden note' }]);
            throw new Error('definite rejection');
        };
        await mount();
        await submit();
        expect(store.getAttachedFiles(owner).map(entry => entry.id)).toEqual(['a']);
        expect(store.getAttachedFiles(other).map(entry => entry.id)).toEqual(['b']);
        expect(store.getPendingSyntheticParts()).toEqual([{ text: 'other hidden note' }]);
        expect(store.getPendingSyntheticParts(composerRecoveryMailbox(owner))).toEqual([{ ...hidden, synthetic: true }]);
        expect(store.getPendingSyntheticParts(composerRecoveryMailbox(other))).toBeNull();
        expect(restoreDraftCalls).toEqual([{ target: owner, draft: 'original [a]' }]);
    });

    test('a submit delayed by preparation does not consume the newly opened composer mailbox', async () => {
        const owner = draftIdentity();
        const next = { ...owner, sessionId: 'session-2' };
        const store = useInputStore.getState();
        store.setPendingSyntheticParts([{ text: 'A context' }]);
        draftText = 'message in A';
        prepareDocuments = async () => {
            currentChatDraftIdentityRef.current = next;
            draftText = 'typed in B';
            store.setPendingSyntheticParts([{ text: 'B context' }]);
            return { status: 'ready', prepared: new Map() };
        };
        const outgoing: unknown[] = [];
        sendMessageImpl = async (...args) => { outgoing.push([args[0], args[6]]); };
        await mount();
        await submit();
        expect(outgoing).toEqual([['message in A', [{ text: 'A context', synthetic: true }]]]);
        expect(store.getPendingSyntheticParts()).toEqual([{ text: 'B context' }]);
        expect(draftText).toBe('typed in B');
    });

    test('a recovered hidden note is sent exactly once and accepted or unknown sends do not re-arm it', async () => {
        const owner = draftIdentity();
        const store = useInputStore.getState();
        const key = composerRecoveryMailbox(owner);
        const next = { text: 'original hidden note', synthetic: true };
        store.setPendingSyntheticParts([next], key);
        draftText = 'retry';
        const payloads: unknown[] = [];
        sendMessageImpl = async (...args) => {
            payloads.push(args[6]);
            if (payloads.length === 1) throw new AmbiguousSendAdoptedError('receipt pending');
        };
        await mount();
        await submit();
        expect(restoreDraftCalls).toEqual([]);
        expect(store.getPendingSyntheticParts(key)).toBeNull();
        draftText = 'new prompt';
        await mount();
        await submit();
        expect(payloads).toEqual([[next], undefined]);
    });

    test.each(['accepted', 'rejected'] as const)('a later %s receipt decides whether the original context returns', async (outcome) => {
        const owner = draftIdentity();
        const ownerSessionId = owner.sessionId;
        if (!ownerSessionId) throw new Error('missing fixture session');
        const key = composerRecoveryMailbox(owner);
        const note = { text: 'deferred hidden note', synthetic: true };
        const pending = Promise.withResolvers<PromptReceiptResult>();
        const store = useInputStore.getState();
        store.setPendingSyntheticParts([note], key);
        draftText = 'uncertain original';
        let reconciliation: Promise<unknown> | undefined;
        sendMessageImpl = async () => {
            const error = new AmbiguousSendAdoptedError('timeout');
            error.sessionId = ownerSessionId;
            error.correlationId = 'test-receipt';
            reconciliation = reconcileInterruptedSend({
                runtimeKey: getRuntimeKey(), runtimeRevision: getRuntimeSwitchRevision(),
                sessionId: ownerSessionId, correlationId: error.correlationId, content: draftText,
                restoreDraft: () => undefined, reconcileAccepted: null, removePendingEcho: null,
                notifyResolved: () => undefined, queryReceipt: () => pending.promise,
            }, { pollDelays: [], now: () => 0 });
            throw error;
        };
        await mount();
        await submit();
        expect(restoreDraftCalls).toEqual([]);
        expect(store.getPendingSyntheticParts(key)).toBeNull();
        const common = { sessionId: ownerSessionId, correlationId: 'test-receipt', operation: 'send' as const, expiresAt: 20 };
        const received: PromptReceiptResult = outcome === 'accepted'
            ? { status: outcome, receipt: { ...common, outcome, runId: 'fixture-run', acceptedAt: 10 } }
            : { status: outcome, receipt: { ...common, outcome, code: 'RUN_ACTIVE', detail: 'Fixture refusal', rejectedAt: 10 } };
        await act(async () => { pending.resolve(received); await reconciliation; });
        expect(restoreDraftCalls).toEqual(outcome === 'accepted' ? [] : [{ target: owner, draft: 'uncertain original' }]);
        expect(store.getPendingSyntheticParts(key)).toEqual(outcome === 'accepted' ? null : [note]);
    });

    describe('first message', () => {
        const h = installHarness();
        beforeEach(async () => {
            draftText = 'read @notes.docx';
            currentSessionIdOverride = null;
            newSessionDraftOpenOverride = true;
            newSessionDraftOverride = { draftId: 42, open: true, target: 'project', directoryOverride: '/repo',
                preserveDirectoryOverride: true, parentID: null, workDraftId: 'work-42' };
            useSessionUIStore.setState({ currentSessionId: null, currentSessionDirectory: null, newSessionDraft: newSessionDraftOverride });
            chatDraftIdentityOverride = createChatDraftIdentity(getRuntimeKey(), '/repo', 'draft:work-42');
            currentChatDraftIdentityRef.current = chatDraftIdentityOverride;
            useInputStore.getState().selectAttachmentDraft(chatDraftIdentityOverride);
            sendMessageImpl = draftSubmit.submitSessionMessage;
        });

        test('intake, held copy, and delivery all share one claim and use the original prompt', async () => {
            const store = useInputStore.getState();
            draftText = 'summarize [a]';
            waitForIntake = async () => {
                store.setAttachedFiles([{ ...file('a'), saveCopyOnSend: true }, file('later')]);
                draftText = 'a different message [later]';
                return true;
            };
            const save = h.stub(workspaceAttachments, 'saveWorkspaceAttachments', async () => [{ filename: 'a', path: '/repo/a' }]);
            const sent: string[][] = [];
            sendMessageImpl = async (text, _provider, _model, _agent, files) => {
                sent.push([text, ...(files ?? []).map(entry => entry.id)]);
            };
            await mount();
            const send = handleSubmit!;
            await act(async () => { await Promise.all([send(), send()]); });
            expect(save).toHaveBeenCalledTimes(1);
            expect(sent).toEqual([['summarize [a]', 'a', 'a-saved-copy']]);
            expect(draftText).toBe('a different message [later]');
            expect(store.getAttachedFiles().map(entry => entry.id)).toEqual(['later']);
            expect(availability.pendingFirstSend).toBeNull();
        });

        test('failed preparation and rejection both release the claim, retaining the original files and newer edits', async () => {
            const store = useInputStore.getState();
            draftText = 'original [a]';
            const original = file('a');
            store.setAttachedFiles([original]);
            prepareDocuments = async () => ({ status: 'failed', filename: 'notes.docx' });
            await mount();
            await submit();
            expect(draftText).toBe('original [a]');
            expect(store.getAttachedFiles()).toEqual([original]);
            expect(availability.pendingFirstSend).toBeNull();
            prepareDocuments = async () => ({ status: 'ready', prepared: new Map() });
            sendMessageImpl = async () => {
                draftText = 'later [b]';
                store.setAttachedFiles([file('b')]);
                throw new Error('delivery rejected');
            };
            await mount();
            await submit();
            expect(draftText).toBe('later [b]\n\noriginal [a]');
            expect(store.getAttachedFiles().map(entry => entry.id)).toEqual(['b', 'a']);
            expect(restoreDraftCalls).toEqual([{ target: chatDraftIdentityOverride, draft: 'original [a]' }]);
            expect(availability.pendingFirstSend).toBeNull();
        });

        test('only the auto-selected receipt receives the follow-up and its files, merged with new session edits', async () => {
            const store = useInputStore.getState();
            const target = createChatDraftIdentity(getRuntimeKey(), '/repo', 'admitted');
            prepareDocuments = async () => {
                draftText = 'follow-up [b]';
                confirmedMentionsRef.current = new Set(['follow.ts']);
                store.setAttachedFiles([file('b')]);
                return { status: 'ready', prepared: new Map() };
            };
            sendMessageImpl = async (...args) => {
                useSessionUIStore.setState({ currentSessionId: 'admitted', materializedDraftSessionId: 'admitted' });
                args[9]?.onSessionCreated?.({ sessionId: 'admitted', directory: '/repo' });
                currentChatDraftIdentityRef.current = target;
                store.selectAttachmentDraft(target);
                store.setAttachedFiles([file('c')]);
                draftText = 'new editor [c]';
                confirmedMentionsRef.current = new Set(['new.ts']);
            };
            await mount();
            await submit();
            expect(restoreDraftCalls).toEqual([{ target, draft: 'follow-up [b]' }]);
            expect(draftText).toBe('new editor [c]\n\nfollow-up [b]');
            expect([...confirmedMentionsRef.current]).toEqual(['new.ts', 'follow.ts']);
            expect(store.getAttachedFiles().map(entry => entry.id)).toEqual(['c', 'b']);
            expect(store.getAttachedFiles(chatDraftIdentityOverride)).toEqual([]);
        });

        test('two submissions during preparation create one session and one run; the guard follows admission', async () => {
            let creates = 0;
            let intakes = 0;
            const preparing = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            const admitted = Promise.withResolvers<void>();
            const complete = Promise.withResolvers<void>();
            waitForIntake = async () => { intakes++; return false; };
            prepareDocuments = async () => {
                preparing.resolve();
                await release.promise;
                return { status: 'ready', prepared: new Map() };
            };
            h.stub(canonicalClient, 'createSession', async request => ({ session: h.hostSession('created-' + ++creates, request.workspaceId) }));
            const runs: string[] = [];
            h.stub(canonicalClient, 'createRun', async (id, request) => {
                runs.push(request.input.text);
                admitted.resolve();
                await complete.promise;
                return h.runAck(id);
            });
            await mount();
            const first = handleSubmit!;
            const submissions: Promise<void>[] = [];
            await act(async () => {
                submissions.push(first(), first());
                await preparing.promise;
            });
            const preparingState = availability.pendingFirstSend?.sessionCreated;
            await act(async () => { release.resolve(); await admitted.promise; });
            newSessionDraftOpenOverride = false;
            currentSessionIdOverride = 'created-1';
            await mount();
            const admittedState = availability.pendingFirstSend?.sessionCreated;
            currentSessionIdOverride = 'other';
            await mount();
            expect(availability.pendingFirstSend).toBeNull();
            await act(async () => { complete.resolve(); await Promise.all(submissions); });
            expect({ creates, runs, intakes }).toEqual({ creates: 1, runs: ['read @notes.docx'], intakes: 1 });
            expect([preparingState, admittedState]).toEqual([false, true]);
            currentSessionIdOverride = 'created-1';
            await mount();
            expect(availability.pendingFirstSend).toBeNull();
        });
    });

    test('a post-creation send failure restores the typed text under the reopened draft identity, not the created session identity', async () => {
        draftText = 'a long prompt the user typed';
        const workDraftIdentity = createChatDraftIdentity('host', '/repo', 'draft:work-1');
        if (!workDraftIdentity) throw new Error('work draft identity missing');
        chatDraftIdentityOverride = workDraftIdentity;
        currentSessionIdOverride = null;
        newSessionDraftOpenOverride = true;
        newSessionDraftOverride = { draftId: 1, open: true, target: 'chat', directoryOverride: null, parentID: null, workDraftId: 'work-1' };
        sendMessageImpl = async (...args) => {
            const options = args[9];
            options?.onSessionCreated?.({ sessionId: 'ses_created', directory: '/repo' });
            throw new Error('definite transport failure');
        };
        useInputStore.getState().selectAttachmentDraft(workDraftIdentity);
        await mount();
        await submit();
        expect(restoreDraftCalls.length).toBeGreaterThan(0);
        for (const call of restoreDraftCalls) {
            expect(call.target).toEqual(workDraftIdentity);
        }
    });
});

describe('useComposerDraft persistNow non-current clear', () => {
    test('clearing a previously viewed session draft clears its memory entry without clobbering the active session mentions', async () => {
        const win = new Window({ url: 'http://localhost/' });
        const overrides = {
            window: win,
            document: win.document,
            localStorage: win.localStorage,
            requestAnimationFrame: win.requestAnimationFrame.bind(win),
            cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
            IS_REACT_ACT_ENVIRONMENT: true,
        };
        const previous = new Map(Object.keys(overrides).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
        for (const [key, value] of Object.entries(overrides)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

        const session1 = createChatDraftIdentity('host', '/repo', 'session-1');
        const session2 = createChatDraftIdentity('host', '/repo', 'session-2');
        if (!session1 || !session2) throw new Error('draft identities missing');
        getDeferredSafeStorage().removeItem('ohpichamber.chatDrafts.v2');

        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        const textStore = createComposerText('/compact');
        const mentionsRef = { current: new Set<string>() };
        let controls: ComposerDraftControls | null = null;

        const DraftHarness = ({ identity }: { identity: NonNullable<typeof session1> }) => {
            const setMessage = React.useCallback((next: string) => { textStore.set(next); }, []);
            controls = useComposerDraft({
                text: textStore,
                setMessage,
                confirmedMentionsRef: mentionsRef,
                identity,
                persistEnabled: true,
                initialDraft: { text: '/compact', identity: session1 },
            });
            return null;
        };

        try {
            await act(async () => { root.render(<DraftHarness identity={session1} />); });
            await act(async () => { root.render(<DraftHarness identity={session2} />); });
            expect(textStore.get()).toBe('');
            mentionsRef.current = new Set(['src/session2.ts']);
            act(() => { controls?.persistNow(session1, ''); });
            expect([...mentionsRef.current]).toEqual(['src/session2.ts']);
            await act(async () => { root.render(<DraftHarness identity={session1} />); });
            expect(textStore.get()).toBe('');
        } finally {
            await act(async () => { root.unmount(); });
            host.remove();
            for (const [key, descriptor] of previous) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        }
    });
});
