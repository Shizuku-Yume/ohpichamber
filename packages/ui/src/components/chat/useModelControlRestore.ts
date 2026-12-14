import React from 'react';
import { formatModelRef, type Agent } from '@ohpichamber/agent-contract';
import { isDraftSessionId } from '@/lib/sessionIdentity';
import {
    areModelChoicesEqual,
    extractSessionRecordModelChoice,
    findLatestUserModelChoice,
    shouldPreserveManualModelOverride,
    type ModelPair,
} from '@/lib/messages/userModelChoice';
import { afterDelay } from '@/lib/timing/afterDelay';
import type { ProviderWithModelList } from '@/stores/config/types';
import { useConfigStore } from '@/stores/useConfigStore';
import { useSelectionStore } from '@/sync/selection-store';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useDirectorySync, useSessionMessagesSelector, useSessionRenderable, useSessionSelector } from '@/sync/sync-context';
import { useSync } from '@/sync/use-sync';
import type { ComposerModelSelection } from './pinnedComposerSelection';

export type ModelApplyResult = 'applied' | 'provider-missing' | 'model-missing';

type RestoreContext = {
    selection?: ComposerModelSelection;
    currentSessionId: string | null;
    currentSessionDirectory: string;
    currentAgentName?: string;
    activeRunModel: ModelPair | null;
    contextHydrated: boolean;
    providers: ProviderWithModelList[];
    providersResolved: boolean;
    agents: Agent[];
    agentsResolved: boolean;
    stickySessionAgentRef: React.RefObject<{ sessionId: string; agent: string } | null>;
    resolveLiveAgentName: () => string | undefined;
    tryApplyModelSelection: (providerId: string, modelId: string, agentName?: string) => ModelApplyResult;
    applyModelSelectionWithVariant: (providerId: string, modelId: string, variant: string | null | undefined, agentName?: string) => ModelApplyResult;
    getModelVariantOptions: (providerId: string, modelId: string) => string[];
    resolveModelVariantSelection: (providerId: string, modelId: string) => string | null | undefined;
};

export const useModelControlRestore = ({
    selection, currentSessionId, currentSessionDirectory, currentAgentName, activeRunModel, contextHydrated,
    providers, providersResolved, agents, agentsResolved, stickySessionAgentRef, resolveLiveAgentName,
    tryApplyModelSelection, applyModelSelectionWithVariant, getModelVariantOptions, resolveModelVariantSelection,
}: RestoreContext) => {
    const setAgent = useConfigStore((state) => state.setAgent);
    const sync = useSync();

    const getSessionModelSelection = useSelectionStore((state) => state.getSessionModelSelection);
    const sessionSavedModel = useSelectionStore((state) => (
        currentSessionId && !selection ? state.sessionModelSelections.get(currentSessionId) ?? null : null
    ));
    const materializedDraftSessionId = useSessionUIStore((state) => (
        selection ? null : state.materializedDraftSessionId
    ));
    const saveSessionModelSelection = useSelectionStore((state) => state.saveSessionModelSelection);
    const saveSessionAgentSelection = useSelectionStore((state) => state.saveSessionAgentSelection);
    const getAgentModelForSession = useSelectionStore((state) => state.getAgentModelForSession);
    const getAgentModelVariantForSession = useSelectionStore((state) => state.getAgentModelVariantForSession);

    const latestLoadedUserChoiceRestoreRef = React.useRef<string | null>(null);
    const restoredSessionSelectionRef = React.useRef<string | null>(null);

    const hasRenderableCurrentSessionSnapshot = useSessionRenderable(
        currentSessionId ?? '',
        currentSessionDirectory ?? undefined,
    );
    // A sent choice may restore the composer after its transcript is loaded.
    // Canonical sessions do not carry a separate legacy agent-selection record.
    const sessionRecordChoice = useSessionSelector(
        currentSessionId ?? undefined,
        currentSessionDirectory ?? undefined,
        extractSessionRecordModelChoice,
        areModelChoicesEqual,
    );
    const latestReplyChoice = useSessionMessagesSelector(
        currentSessionId ?? '',
        currentSessionDirectory ?? undefined,
        findLatestUserModelChoice,
        areModelChoicesEqual,
    );
    const snapshotSelectionModel = useDirectorySync(
        React.useCallback((state) => (
            currentSessionId ? state.snapshot[currentSessionId]?.selection?.model ?? null : null
        ), [currentSessionId]),
        currentSessionDirectory ?? undefined,
    );
    const latestLoadedUserChoice = React.useMemo(() => {
        if (selection) return null;
        return sessionRecordChoice ?? latestReplyChoice;
    }, [latestReplyChoice, selection, sessionRecordChoice]);

    React.useEffect(() => {
        if (!currentSessionId || isDraftSessionId(currentSessionId)) {
            latestLoadedUserChoiceRestoreRef.current = null;
            return;
        }

        // The session record needs no loaded transcript; a message-derived
        // choice does, so a partial snapshot is never treated as authoritative.
        const snapshotReady = hasRenderableCurrentSessionSnapshot || Boolean(sessionRecordChoice);
        if (!contextHydrated || providers.length === 0 || !snapshotReady || !latestLoadedUserChoice?.providerId || !latestLoadedUserChoice.modelId) {
            return;
        }
        if (activeRunModel && (latestLoadedUserChoice.providerId !== activeRunModel.providerId || latestLoadedUserChoice.modelId !== activeRunModel.modelId)) {
            return;
        }

        const restoreKey = [
            currentSessionId,
            latestLoadedUserChoice.id,
            latestLoadedUserChoice.agent ?? '',
            latestLoadedUserChoice.providerId,
            latestLoadedUserChoice.modelId,
            latestLoadedUserChoice.variant ?? '',
        ].join('|');

        if (latestLoadedUserChoiceRestoreRef.current === restoreKey) {
            return;
        }

        // A message without an agent retains the composer's saved profile.
        const restoreAgentName = latestLoadedUserChoice.agent || resolveLiveAgentName() || undefined;

        // The record's model follows the agent's rule: one the composer has
        // not reconciled with yet is a newer switch (another client, a plugin)
        // and outranks a model or route picked here.
        const recordModelKey = sessionRecordChoice && latestLoadedUserChoice === sessionRecordChoice
            ? `${formatModelRef(sessionRecordChoice)}#${sessionRecordChoice.variant ?? ''}`
            : null;
        const recordModelSwitched = recordModelKey !== null
            && useSelectionStore.getState().isSessionModelSwitched(currentSessionId, recordModelKey);
        const markRecordModelFollowed = () => {
            if (recordModelKey) useSelectionStore.getState().markSessionModelFollowed(currentSessionId, recordModelKey);
        };

        const savedSessionModel = getSessionModelSelection(currentSessionId);
        if (!recordModelSwitched && shouldPreserveManualModelOverride({
            selectionSource: useConfigStore.getState().selectionSource,
            savedSessionModel,
            candidate: latestLoadedUserChoice,
        })) {
            if (savedSessionModel) {
                applyModelSelectionWithVariant(
                    savedSessionModel.providerId,
                    savedSessionModel.modelId,
                    resolveModelVariantSelection(savedSessionModel.providerId, savedSessionModel.modelId),
                    restoreAgentName,
                );
            }
            markRecordModelFollowed();
            latestLoadedUserChoiceRestoreRef.current = restoreKey;
            // The saved-selections effect must still get its one-time run so the
            // persisted session agent is applied via setAgent; only the model
            // was restored here.
            return;
        }

        if (restoreAgentName && useConfigStore.getState().currentAgentName !== restoreAgentName) {
            setAgent(restoreAgentName, { keepModel: true });
        }

        const historicalVariant = latestLoadedUserChoice.variant
            && getModelVariantOptions(latestLoadedUserChoice.providerId, latestLoadedUserChoice.modelId).includes(latestLoadedUserChoice.variant)
            ? latestLoadedUserChoice.variant
            : undefined;
        // A saved choice may be newer than the last sent message, including an
        // explicit Default. Reloading history must not replace that choice.
        const savedVariant = currentSessionId && restoreAgentName
            ? getAgentModelVariantForSession(
                currentSessionId,
                restoreAgentName,
                latestLoadedUserChoice.providerId,
                latestLoadedUserChoice.modelId,
            )
            : undefined;
        // A newer switch brings its own route; a record without one says
        // nothing about routing, so the saved choice stays.
        let restoredVariant: string | null | undefined = savedVariant !== undefined ? savedVariant : historicalVariant;
        if (recordModelSwitched && historicalVariant) restoredVariant = historicalVariant;
        const applyResult = applyModelSelectionWithVariant(
            latestLoadedUserChoice.providerId,
            latestLoadedUserChoice.modelId,
            restoredVariant,
            restoreAgentName,
        );
        if (applyResult !== 'applied') {
            return;
        }

        if (latestLoadedUserChoice.agent) {
            saveSessionAgentSelection(currentSessionId, latestLoadedUserChoice.agent);
        }
        saveSessionModelSelection(currentSessionId, latestLoadedUserChoice.providerId, latestLoadedUserChoice.modelId);
        markRecordModelFollowed();
        latestLoadedUserChoiceRestoreRef.current = restoreKey;
        restoredSessionSelectionRef.current = currentSessionId;

    }, [
        currentSessionId,
        currentAgentName,
        contextHydrated,
        providers,
        hasRenderableCurrentSessionSnapshot,
        latestLoadedUserChoice,
        sessionRecordChoice,
        resolveLiveAgentName,
        setAgent,
        applyModelSelectionWithVariant,
        tryApplyModelSelection,
        getAgentModelVariantForSession,
        getModelVariantOptions,
        getSessionModelSelection,
        resolveModelVariantSelection,
        activeRunModel,
        saveSessionAgentSelection,
        saveSessionModelSelection,
    ]);

    React.useEffect(() => {
        if (!currentSessionId || isDraftSessionId(currentSessionId)) {
            latestLoadedUserChoiceRestoreRef.current = null;
            restoredSessionSelectionRef.current = null;
            return;
        }

        // Persisted selections hydrate a session once. Live agent changes are
        // resolved by setAgent and must not be overwritten by session history.
        if (restoredSessionSelectionRef.current === currentSessionId) {
            return;
        }

        if (!contextHydrated || !providersResolved) {
            return;
        }

        const applySavedSelections = (): 'resolved' | 'waiting' | 'continue' => {
            const savedSessionModel = sessionSavedModel ?? getSessionModelSelection(currentSessionId);
            const savedAgentName = currentSessionId
                ? useSelectionStore.getState().getSessionAgentSelection(currentSessionId)
                : null;
            if (savedAgentName) {
                const savedModel = getAgentModelForSession(currentSessionId, savedAgentName);
                if (savedModel) {
                    const result = tryApplyModelSelection(savedModel.providerId, savedModel.modelId, savedAgentName);
                    if (result === 'applied') {
                        if (currentAgentName !== savedAgentName) {
                            setAgent(savedAgentName, { keepModel: true });
                        }
                        return 'resolved';
                    }
                    if (result === 'provider-missing') {
                        return 'waiting';
                    }
                } else {
                    if (agentsResolved) {
                        const savedAgent = agents.find((agent) => agent.agentId === savedAgentName);
                        if (currentAgentName !== savedAgentName) {
                            setAgent(savedAgentName);
                        }
                        if (savedAgent?.model) {
                            return 'resolved';
                        }
                    }
                }
            }

            const knownSessionModel = savedSessionModel ?? snapshotSelectionModel ?? null;
            if (knownSessionModel) {
                const result = tryApplyModelSelection(knownSessionModel.providerId, knownSessionModel.modelId, savedAgentName ?? undefined);
                if (result === 'applied') {
                    if (savedAgentName && currentAgentName !== savedAgentName) {
                        setAgent(savedAgentName, { keepModel: true });
                    }
                    return 'resolved';
                }
                return 'waiting';
            }

            if (!agentsResolved) {
                return 'waiting';
            }

            for (const agent of agents) {
                const selection = getAgentModelForSession(currentSessionId, agent.agentId);
                if (!selection) {
                    continue;
                }

                const result = tryApplyModelSelection(selection.providerId, selection.modelId, agent.agentId);
                if (result === 'applied') {
                    if (currentAgentName !== agent.agentId) {
                        setAgent(agent.agentId, { keepModel: true });
                    }
                    const stickyAgent = stickySessionAgentRef.current?.sessionId === currentSessionId ? stickySessionAgentRef.current.agent : null;
                    const existingSelection = useSelectionStore.getState().getSessionAgentSelection(currentSessionId) || stickyAgent;
                    if (!existingSelection) {
                        saveSessionAgentSelection(currentSessionId, agent.agentId);
                    }
                    return 'resolved';
                }
                return 'waiting';
            }

            return 'continue';
        };

        const applyFallbackAgent = () => {
            if (agents.length === 0) {
                return;
            }

            const stickyAgent = currentSessionId && stickySessionAgentRef.current?.sessionId === currentSessionId
                ? stickySessionAgentRef.current.agent
                : null;
            const existingSelection = currentSessionId
                ? (useSelectionStore.getState().getSessionAgentSelection(currentSessionId) || stickyAgent)
                : null;

            const savedModel = currentSessionId ? (sessionSavedModel ?? getSessionModelSelection(currentSessionId)) : null;
            if (savedModel || snapshotSelectionModel) {
                return;
            }

            // Keep a valid saved profile instead of replacing it with a fallback.
            const preferred = existingSelection || currentAgentName;
            if (preferred && agents.some((agent) => agent.agentId === preferred)) {
                if (currentAgentName !== preferred) {
                    setAgent(preferred);
                }
                return;
            }

            const fallbackAgent = agents[0];
            if (!fallbackAgent) {
                return;
            }

            if (!existingSelection) {
                saveSessionAgentSelection(currentSessionId, fallbackAgent.agentId);
            }

            if (currentAgentName !== fallbackAgent.agentId) {
                setAgent(fallbackAgent.agentId);
            }

            if (fallbackAgent.model) {
                tryApplyModelSelection(fallbackAgent.model.providerId, fallbackAgent.model.modelId, fallbackAgent.agentId);
            }
        };

        const savedOutcome = applySavedSelections();
        if (savedOutcome === 'resolved') {
            if (agentsResolved) {
                restoredSessionSelectionRef.current = currentSessionId;
            }
            return;
        }
        if (savedOutcome === 'waiting') {
            return;
        }

        if (!hasRenderableCurrentSessionSnapshot) {
            // The session's own directory: falling back to the sync directory
            // loads a worktree session into the wrong store and races the
            // chat's own load under a different dedupe key.
            const sessionDirectory = currentSessionDirectory ?? undefined;
            if (!sync.isLoading(currentSessionId, sessionDirectory)) {
                void sync.ensureSessionRenderable(currentSessionId, false, sessionDirectory);
            }
            return;
        }

        if (latestLoadedUserChoice) {
            return;
        }

        if (materializedDraftSessionId === currentSessionId) {
            return;
        }

        applyFallbackAgent();
        restoredSessionSelectionRef.current = currentSessionId;
    }, [
        currentSessionId,
        currentSessionDirectory,
        hasRenderableCurrentSessionSnapshot,
        latestLoadedUserChoice,
        agents,
        agentsResolved,
        providersResolved,
        currentAgentName,
        sessionSavedModel,
        stickySessionAgentRef,
        materializedDraftSessionId,
        snapshotSelectionModel,
        getSessionModelSelection,
        getAgentModelForSession,
        setAgent,
        tryApplyModelSelection,
        saveSessionAgentSelection,
        contextHydrated,
        providers,
        sync,
    ]);

    const prevAgentNameRef = React.useRef<string | undefined>(undefined);
    React.useEffect(() => {
        if (selection || !contextHydrated || currentAgentName === prevAgentNameRef.current) return;
        prevAgentNameRef.current = currentAgentName;
        if (!currentAgentName || !currentSessionId) return;

        return afterDelay(50, () => {
            try {
                const persistedChoice = getAgentModelForSession(currentSessionId, currentAgentName);
                if (persistedChoice) {
                    tryApplyModelSelection(persistedChoice.providerId, persistedChoice.modelId, currentAgentName);
                }
            } catch (error) {
                console.error('[ModelControls] Agent change error:', error);
            }
        });
    }, [currentAgentName, currentSessionId, getAgentModelForSession, tryApplyModelSelection, contextHydrated, selection]);
};
