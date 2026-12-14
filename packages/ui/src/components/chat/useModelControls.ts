import React from 'react';
import { modelRefInstanceKey, type Model } from '@ohpichamber/agent-contract';
import { useCatalogReadiness } from '@/hooks/useCatalogReadiness';
import { useIsTextTruncated } from '@/hooks/useIsTextTruncated';
import { useOpenWhenReady } from '@/hooks/useOpenWhenReady';
import { useDeviceInfo } from '@/lib/device';
import { getIntlLocale, useI18n } from '@/lib/i18n';
import type { ModelPair } from '@/lib/messages/userModelChoice';
import { mergeModelMetadataWithLiveModel } from '@/lib/modelMetadata';
import { getReasoningEffortLevels } from '@/lib/modelThinkingLevels';
import { markStartupTrace } from '@/lib/startupTrace';
import { onEachFrame } from '@/lib/timing/onEachFrame';
import { useContextStore } from '@/stores/contextStore';
import { selectAgentsForDirectory, useAgentsStore } from '@/stores/useAgentsStore';
import { useConfigStore, selectKnownCatalogModel } from '@/stores/useConfigStore';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useUIStore } from '@/stores/useUIStore';
import { ROOT_SELECTION_AGENT, useSelectionStore } from '@/sync/selection-store';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useDirectorySync } from '@/sync/sync-context';
import { useChatColumnActions } from './chatColumnSession';
import type { MobileControlsPanel } from './mobileControlsUtils';
import { formatTokens, modelDetails, modelRowBadges } from './modelControlMetadata';
import { findCatalogModel, modelLabel, resolveComposerEffort, resolveModelRoute, stepEffort } from './modelControlOptions';
import type { ComposerModelSelection } from './pinnedComposerSelection';
import { useSessionRecordModel } from './sessionRecordModel';
import { useModelControlRestore, type ModelApplyResult } from './useModelControlRestore';

export type ModelControlsProps = {
    className?: string;
    mobilePanel?: MobileControlsPanel;
    onMobilePanelChange?: (panel: MobileControlsPanel) => void;
    /** Offers "Run on several models" at the top of the desktop model picker. */
    onRunInParallel?: () => void;
} & (
        | { selection?: never; sessionId?: never }
        | {
            selection: ComposerModelSelection;
            sessionId: string | null;
        }
    );

export type ModelControlsState = ReturnType<typeof useModelControls>;

export const useModelControls = ({
    mobilePanel,
    onMobilePanelChange,
    selection,
    sessionId: controlledSessionId,
}: ModelControlsProps) => {
    const { t, locale } = useI18n();
    const { focusInput: focusColumnInput } = useChatColumnActions();
    const currentSessionId = useSessionUIStore((s) => selection || s.newSessionDraft.open ? null : s.currentSessionId);
    const getDirectoryForSession = useSessionUIStore((s) => s.getDirectoryForSession);
    const currentDirectory = useDirectoryStore((state) => state.currentDirectory);
    const currentSessionDirectory = (controlledSessionId ? getDirectoryForSession(controlledSessionId) : undefined)
        ?? (currentSessionId ? getDirectoryForSession(currentSessionId) : undefined)
        ?? currentDirectory;
    const { isReady, isUnavailable } = useCatalogReadiness('models', currentSessionDirectory);
    const { isReady: agentsResolved } = useCatalogReadiness('agents', currentSessionDirectory);
    const readinessLabel = isUnavailable ? t('common.unavailable') : t('common.loading');
    const providers = useConfigStore((state) => state.providers);
    const agents = useAgentsStore((state) => selectAgentsForDirectory(state, currentSessionDirectory));
    const loadAgents = useAgentsStore((state) => state.loadAgents);
    React.useEffect(() => {
        void loadAgents(currentSessionDirectory);
    }, [currentSessionDirectory, loadAgents]);
    const configProviderId = useConfigStore((state) => selection ? selection.model?.providerId ?? '' : state.currentProviderId);
    const configModelId = useConfigStore((state) => selection ? selection.model?.modelId ?? '' : state.currentModelId);
    const { model: sessionModel, active: activeRunModel } = useSessionRecordModel(currentSessionId, currentSessionDirectory);
    const currentProviderId = sessionModel?.providerId ?? configProviderId;
    const currentModelId = sessionModel?.modelId ?? configModelId;
    const effectiveCurrentVariant = useConfigStore((state) => state.currentVariant);
    const currentVariantSelection = useConfigStore((state) => state.currentVariantSelection);
    const currentVariant = selection
        ? selection.variant ?? undefined
        : currentVariantSelection.override === null ? undefined : currentVariantSelection.override ?? effectiveCurrentVariant;
    const configuredCurrentReasoningEffort = useConfigStore((state) => state.currentReasoningEffort);
    const currentAgentName = useConfigStore((state) => selection ? selection.agent : state.currentAgentName);
    const settingsDefaultReasoningEffort = useConfigStore((state) => state.settingsDefaultReasoningEffort);
    const defaultsLoaded = useConfigStore((state) => state.settingsDefaultsLoaded);
    const providersResolved = useConfigStore((state) => state.providersLoaded);
    const modelSelectionReady = Boolean(currentModelId) || (selection ? isReady : defaultsLoaded && providersResolved);
    const setProvider = useConfigStore((state) => state.setProvider);
    const requestProviderConnect = useUIStore((state) => state.setSettingsProvidersConnectRequested);
    const setModel = useConfigStore((state) => state.setModel);
    const setCurrentVariant = useConfigStore((state) => state.setCurrentVariant);
    const setCurrentVariantOverride = useConfigStore((state) => state.setCurrentVariantOverride);
    const setCurrentReasoningEffort = useConfigStore((state) => state.setCurrentReasoningEffort);
    const getCurrentProvider = useConfigStore((state) => state.getCurrentProvider);
    const getModelMetadata = useConfigStore((state) => state.getModelMetadata);
    const tracedReadyRef = React.useRef(false);

    React.useEffect(() => {
        if (selection || tracedReadyRef.current || !isReady) return;
        tracedReadyRef.current = true;
        markStartupTrace('ModelControls:ready', {
            providers: providers.length,
            agents: agents.length,
            currentProviderId,
            currentModelId,
            currentAgentName,
        });
    }, [agents.length, currentAgentName, currentModelId, currentProviderId, isReady, providers.length, selection]);

    const saveSessionModelSelection = useSelectionStore((state) => state.saveSessionModelSelection);
    const saveAgentModelForSession = useSelectionStore((state) => state.saveAgentModelForSession);
    const saveAgentModelVariantForSession = useSelectionStore((state) => state.saveAgentModelVariantForSession);
    const getAgentModelVariantForSession = useSelectionStore((state) => state.getAgentModelVariantForSession);
    const saveAgentModelReasoningEffortForSession = useSelectionStore((state) => state.saveAgentModelReasoningEffortForSession);

    const contextHydrated = useContextStore((state) => state.hasHydrated);

    const sessionSavedAgentName = useSelectionStore((state) =>
        currentSessionId ? state.sessionAgentSelections.get(currentSessionId) ?? null : null
    );

    const stickySessionAgentRef = React.useRef<{ sessionId: string; agent: string } | null>(null);
    React.useEffect(() => {
        if (!currentSessionId) {
            stickySessionAgentRef.current = null;
            return;
        }
        if (stickySessionAgentRef.current?.sessionId !== currentSessionId) {
            stickySessionAgentRef.current = sessionSavedAgentName
                ? { sessionId: currentSessionId, agent: sessionSavedAgentName }
                : null;
            return;
        }
        if (sessionSavedAgentName) {
            stickySessionAgentRef.current = { sessionId: currentSessionId, agent: sessionSavedAgentName };
        }
    }, [currentSessionId, sessionSavedAgentName]);

    const stickySessionAgentName = currentSessionId && stickySessionAgentRef.current?.sessionId === currentSessionId
        ? stickySessionAgentRef.current.agent
        : null;

    // The session's saved profile takes precedence over the main draft selection.
    const uiAgentName = currentSessionId
        ? (sessionSavedAgentName || stickySessionAgentName || currentAgentName)
        : currentAgentName;
    const effortAgentKey = uiAgentName ?? ROOT_SELECTION_AGENT;
    const savedReasoningEffort = useSelectionStore((state) => currentSessionId
        ? state.getAgentModelReasoningEffortForSession(currentSessionId, effortAgentKey, currentProviderId, currentModelId)
        : undefined);
    const currentCatalogModel = findCatalogModel(providers, currentProviderId, currentModelId);
    const effortOptions = React.useMemo(() => isReady ? getReasoningEffortLevels(currentCatalogModel) : [], [currentCatalogModel, isReady]);
    // The native transcript's last thinking-level entry is the session's stored level.
    const persistedThinkingLevel = useDirectorySync(
        React.useCallback((state) => (
            currentSessionId ? state.snapshot[currentSessionId]?.selection?.thinkingLevel : undefined
        ), [currentSessionId]),
        currentSessionDirectory ?? undefined,
    );
    const selectedReasoningEffort = resolveComposerEffort({
        levels: effortOptions, selection, sessionId: currentSessionId,
        saved: savedReasoningEffort, persisted: persistedThinkingLevel, configured: configuredCurrentReasoningEffort,
        modelDefault: currentCatalogModel?.defaultReasoningEffort, settingsDefault: settingsDefaultReasoningEffort,
    });
    const persistentUnavailable = Boolean(isReady && currentCatalogModel && selectedReasoningEffort === null);
    const routeOptions = currentCatalogModel?.variants ?? [];
    const displayVariant = routeOptions.find((route) => route.variant === currentVariant)?.label ?? currentVariant ?? t('chat.modelControls.default');

    const toggleFavoriteModel = useUIStore((state) => state.toggleFavoriteModel);
    const reorderFavoriteModel = useUIStore((state) => state.reorderFavoriteModel);
    const providerOrder = useUIStore((state) => state.providerOrder);
    const setProviderOrder = useUIStore((state) => state.setProviderOrder);
    const isFavoriteModel = useUIStore((state) => state.isFavoriteModel);
    const addRecentModel = useUIStore((state) => state.addRecentModel);
    const setLastSelectedModel = useUIStore((state) => state.setLastSelectedModel);
    const globalModelSelectorOpen = useUIStore((state) => !selection && state.isModelSelectorOpen);
    const [localModelSelectorOpen, setLocalModelSelectorOpen] = React.useState(false);
    const isModelSelectorOpen = selection ? localModelSelectorOpen : globalModelSelectorOpen;
    const setModelSelectorOpen = useUIStore((state) => state.setModelSelectorOpen);
    const setSettingsDialogOpen = useUIStore((state) => state.setSettingsDialogOpen);
    const setSettingsPage = useUIStore((state) => state.setSettingsPage);
    const hiddenModels = useUIStore((state) => state.hiddenModels);

    const { isMobile: deviceIsMobile } = useDeviceInfo();
    // The composer decides whether it renders the mobile layout from the UI
    // store (the Capacitor shell forces it true even on tablets/iPad, where
    // useDeviceInfo classifies the wide screen as non-mobile). The bottom-sheet
    // panels must follow the SAME source: with the device flag alone, tapping
    // the model/agent chip on an iPad set the panel state while the sheet
    // itself rendered null.
    const uiIsMobile = useUIStore((state) => state.isMobile);
    const isMobile = deviceIsMobile || uiIsMobile;
    const [localMobilePanel, setLocalMobilePanel] = React.useState<MobileControlsPanel>(null);
    const usingExternalMobilePanel = mobilePanel !== undefined && onMobilePanelChange !== undefined;
    const activeMobilePanel = usingExternalMobilePanel ? mobilePanel : localMobilePanel;
    const setActiveMobilePanel = usingExternalMobilePanel ? onMobilePanelChange : setLocalMobilePanel;
    const closeMobilePanel = React.useCallback(() => setActiveMobilePanel(null), [setActiveMobilePanel]);

    const setModelMenuOpen = selection ? setLocalModelSelectorOpen : setModelSelectorOpen;
    const handleModelMenuOpenChange = useOpenWhenReady(controlledSessionId ?? currentSessionId, isReady, isUnavailable, setModelMenuOpen);
    const openAddProviderSettings = React.useCallback(() => {
        requestProviderConnect(true);
        setSettingsPage('providers');
        setSettingsDialogOpen(true);
        setModelMenuOpen(false);
        closeMobilePanel();
    }, [requestProviderConnect, setSettingsPage, setSettingsDialogOpen, setModelMenuOpen, closeMobilePanel]);
    const [desktopModelQuery, setDesktopModelQuery] = React.useState('');

    const focusComposer = React.useCallback(() => {
        onEachFrame(() => {
            focusColumnInput();
            return false;
        });
    }, [focusColumnInput]);

    const prevModelSelectorOpenRef = React.useRef(isModelSelectorOpen);
    React.useEffect(() => {
        const wasOpen = prevModelSelectorOpenRef.current;
        prevModelSelectorOpenRef.current = isModelSelectorOpen;
        if (!isModelSelectorOpen) {
            setDesktopModelQuery('');
            if (wasOpen && !isMobile) focusComposer();
        }
    }, [focusComposer, isModelSelectorOpen, isMobile]);

    const currentProvider = (selection || sessionModel) ? providers.find((provider) => provider.providerId === currentProviderId) : getCurrentProvider();
    const models = Array.isArray(currentProvider?.models) ? currentProvider.models : [];

    const visibleProviders = React.useMemo(() => {
        if (!isMobile) return [];
        const result: typeof providers = [];
        for (const provider of providers) {
            const providerModels = Array.isArray(provider.models) ? provider.models : [];
            const visibleModels = providerModels.filter((model: Model) => {
                const modelId = model.modelId;
                return !hiddenModels.some(
                    (item) => item.providerID === provider.providerId && item.modelID === modelId
                );
            });
            if (visibleModels.length > 0) {
                result.push({ ...provider, models: visibleModels });
            }
        }
        return result;
    }, [isMobile, providers, hiddenModels]);

    const currentModelForMetadata = currentModelId
        ? models.find((model: Model) => model.modelId === currentModelId)
        : undefined;
    // Display only: a directory still starting can expose part of its catalog
    // for a second or two, so a known model name stays on screen. Selection
    // and validation keep reading the active catalog.
    const knownCurrentModel = useConfigStore((state) => (
        currentModelForMetadata ? undefined : selectKnownCatalogModel(state, currentProviderId, currentModelId)
    ));
    const displayCurrentModel = currentModelForMetadata ?? knownCurrentModel;
    const currentMetadata = currentProviderId && currentModelId && currentModelForMetadata
        ? mergeModelMetadataWithLiveModel(currentProviderId, currentModelForMetadata, getModelMetadata(currentProviderId, currentModelId))
        : currentProviderId && currentModelId
            ? getModelMetadata(currentProviderId, currentModelId)
            : undefined;
    const details = React.useMemo(() => modelDetails(currentMetadata, currentModelForMetadata, t, getIntlLocale(locale)),
        [currentMetadata, currentModelForMetadata, t, locale]);
    const providerDisplayName = providers.find((provider) => provider.providerId === currentProviderId)?.name || currentProviderId;
    const currentModelDisplayName = (currentModelId && modelLabel(displayCurrentModel, currentModelId)) || t('chat.modelControls.selectModel');
    const modelLabelRef = React.useRef<HTMLSpanElement>(null);
    const isModelLabelTruncated = useIsTextTruncated(modelLabelRef, [currentModelDisplayName, isMobile]);

    const tryApplyModelSelection = React.useCallback(
        (providerId: string, modelId: string, agentName?: string): ModelApplyResult => {
            if (selection) {
                if (controlledSessionId) {
                    saveSessionModelSelection(controlledSessionId, providerId, modelId);
                    if (selection.agent) saveAgentModelForSession(controlledSessionId, selection.agent, providerId, modelId);
                }
                return 'applied';
            }
            if (!providerId || !modelId) {
                return 'model-missing';
            }

            const provider = providers.find(p => p.providerId === providerId);
            if (!provider) {
                return 'provider-missing';
            }

            const providerModels = Array.isArray(provider?.models) ? provider.models : [];
            const modelExists = providerModels.find((m: Model) => m.modelId === modelId);
            if (!modelExists) {
                return 'model-missing';
            }

            const { currentProviderId: liveProviderId, currentModelId: liveModelId } = useConfigStore.getState();
            const providerMatches = liveProviderId === providerId;
            const modelMatches = liveModelId === modelId;
            if (providerMatches && modelMatches) {
                return 'applied';
            }

            setProvider(providerId);
            setModel(modelId);

            if (currentSessionId) {
                saveSessionModelSelection(currentSessionId, providerId, modelId);
                if (agentName) {
                    saveAgentModelForSession(currentSessionId, agentName, providerId, modelId);
                }
            }

            return 'applied';
        },
        [providers, setProvider, setModel, currentSessionId, saveAgentModelForSession, saveSessionModelSelection, controlledSessionId, selection],
    );

    const getModelReasoningOptions = (providerId: string, modelId: string) =>
        getReasoningEffortLevels(findCatalogModel(providers, providerId, modelId));
    const getModelVariantOptions = React.useCallback((providerId: string, modelId: string) =>
        findCatalogModel(providers, providerId, modelId)?.variants.map((entry) => entry.variant) ?? [], [providers]);

    const resolveInheritedVariantForModel = React.useCallback((providerId: string, modelId: string) => {
        const variantOptions = getModelVariantOptions(providerId, modelId);
        if (variantOptions.length === 0) return undefined;

        let currentInherited: string | undefined;
        if (currentProviderId === providerId && currentModelId === modelId) {
            currentInherited = currentVariantSelection.inherited
                ?? (currentVariantSelection.override === null || currentVariantSelection.override === undefined
                    ? effectiveCurrentVariant
                    : undefined);
        }

        return currentInherited !== undefined && variantOptions.includes(currentInherited)
            ? currentInherited
            : undefined;
    }, [currentModelId, currentProviderId, currentVariantSelection, effectiveCurrentVariant, getModelVariantOptions]);

    const resolveModelVariantSelection = React.useCallback((providerId: string, modelId: string) => {
        const effectiveAgentName = uiAgentName || currentAgentName;
        const selectionSessionId = selection ? controlledSessionId : currentSessionId;
        const saved = selectionSessionId && effectiveAgentName
            ? getAgentModelVariantForSession(selectionSessionId, effectiveAgentName, providerId, modelId)
            : undefined;
        const current = currentProviderId === providerId && currentModelId === modelId ? currentVariant : undefined;
        return resolveModelRoute(getModelVariantOptions(providerId, modelId), saved, current);
    }, [
        currentAgentName,
        currentModelId,
        currentProviderId,
        currentSessionId,
        currentVariant,
        getAgentModelVariantForSession,
        getModelVariantOptions,
        uiAgentName,
        controlledSessionId,
        selection,
    ]);

    const resolveLiveAgentName = React.useCallback(() => {
        if (selection) return selection.agent;
        const liveConfigAgentName = useConfigStore.getState().currentAgentName;
        if (currentSessionId) {
            return useSelectionStore.getState().getSessionAgentSelection(currentSessionId)
                || (stickySessionAgentRef.current?.sessionId === currentSessionId ? stickySessionAgentRef.current.agent : null)
                || liveConfigAgentName
                || currentAgentName;
        }
        return liveConfigAgentName || currentAgentName;
    }, [currentAgentName, currentSessionId, selection]);

    /**
     * Records the route selection independently of reasoning effort. `null`
     * explicitly chooses Default; `undefined` leaves the inherited route in place.
     */
    const commitVariantSelectionForModel = React.useCallback((providerId: string, modelId: string, variant: string | null | undefined, agentNameOverride?: string | null) => {
        if (selection) {
            if (controlledSessionId) {
                saveAgentModelVariantForSession(controlledSessionId, selection.agent ?? ROOT_SELECTION_AGENT, providerId, modelId, variant);
            }
            return;
        }
        const variantOptions = getModelVariantOptions(providerId, modelId);
        if (variantOptions.length === 0) {
            setCurrentVariant(undefined);
            return;
        }

        setCurrentVariantOverride(
            variant,
            resolveInheritedVariantForModel(providerId, modelId),
        );

        const effectiveAgentName = agentNameOverride ?? resolveLiveAgentName();
        if (currentSessionId) {
            saveAgentModelVariantForSession(currentSessionId, effectiveAgentName ?? ROOT_SELECTION_AGENT, providerId, modelId, variant);
        }
    }, [
        currentSessionId,
        getModelVariantOptions,
        resolveInheritedVariantForModel,
        resolveLiveAgentName,
        saveAgentModelVariantForSession,
        setCurrentVariant,
        setCurrentVariantOverride,
        controlledSessionId,
        selection,
    ]);

    const applyModelSelectionWithVariant = React.useCallback((providerId: string, modelId: string, variant: string | null | undefined, agentNameOverride?: string | null) => {
        const effectiveAgentName = agentNameOverride ?? resolveLiveAgentName() ?? undefined;
        const result = tryApplyModelSelection(providerId, modelId, effectiveAgentName);
        if (result !== 'applied') {
            return result;
        }

        if (!selection) addRecentModel(providerId, modelId);
        commitVariantSelectionForModel(providerId, modelId, variant, effectiveAgentName);
        return 'applied';
    }, [addRecentModel, commitVariantSelectionForModel, resolveLiveAgentName, tryApplyModelSelection, selection]);

    useModelControlRestore({
        selection, currentSessionId, currentSessionDirectory, currentAgentName, activeRunModel, contextHydrated,
        providers, providersResolved, agents, agentsResolved, stickySessionAgentRef, resolveLiveAgentName,
        tryApplyModelSelection, applyModelSelectionWithVariant, getModelVariantOptions, resolveModelVariantSelection,
    });

    React.useEffect(() => {
        if (selection || !isReady || !currentCatalogModel || !currentProviderId || !currentModelId || !contextHydrated) return;
        // A selection the new model cannot run is cleared, not rewritten to
        // `off`: clearing returns the composer to OMP's default, while `off`
        // would be an explicit choice the user never made.
        if (configuredCurrentReasoningEffort !== undefined
            && (effortOptions.length === 0 || !effortOptions.includes(configuredCurrentReasoningEffort))) {
            setCurrentReasoningEffort(undefined);
        }
    }, [configuredCurrentReasoningEffort, contextHydrated, currentCatalogModel, currentModelId, currentProviderId, effortOptions, isReady, selection, setCurrentReasoningEffort]);

    const handleVariantSelect = React.useCallback((variant: string | undefined, providerId = currentProviderId, modelId = currentModelId) => {
        if (!providerId || !modelId) return;
        const route = findCatalogModel(providers, providerId, modelId)?.variants.find((option) => option.variant === variant);
        const effort = route?.reasoningEffort ?? 'off';
        const targetId = selection ? controlledSessionId : currentSessionId;
        if (targetId) useSelectionStore.getState().pickSessionModel(targetId, providerId, modelId);
        if (selection) {
            if (!controlledSessionId) return;
            commitVariantSelectionForModel(providerId, modelId, variant ?? null);
            saveAgentModelReasoningEffortForSession(controlledSessionId, selection.agent ?? ROOT_SELECTION_AGENT, providerId, modelId, effort);
            return;
        }
        commitVariantSelectionForModel(providerId, modelId, variant ?? null);
        setCurrentReasoningEffort(effort);
        const agentName = resolveLiveAgentName();
        if (currentSessionId) saveAgentModelReasoningEffortForSession(currentSessionId, agentName ?? ROOT_SELECTION_AGENT, providerId, modelId, effort);
    }, [commitVariantSelectionForModel, currentModelId, currentProviderId, currentSessionId, providers, resolveLiveAgentName, saveAgentModelReasoningEffortForSession, selection, setCurrentReasoningEffort, controlledSessionId]);

    const handleEffortSelect = React.useCallback((effort: string, providerId = currentProviderId, modelId = currentModelId) => {
        const live = useConfigStore.getState();
        const targetModel = findCatalogModel(live.providers, providerId, modelId);
        if (!isReady || !live.providersLoaded || !getReasoningEffortLevels(targetModel).includes(effort)) return;
        if (providerId !== currentProviderId || modelId !== currentModelId) {
            if (tryApplyModelSelection(providerId, modelId) !== 'applied') return;
        }
        if (!selection) {
            setCurrentReasoningEffort(effort);
            setCurrentVariantOverride(null, resolveInheritedVariantForModel(providerId, modelId));
        }
        const sessionId = selection ? controlledSessionId : currentSessionId;
        const agentId = selection?.agent ?? resolveLiveAgentName() ?? ROOT_SELECTION_AGENT;
        if (sessionId) {
            useSelectionStore.getState().pickSessionModel(sessionId, providerId, modelId);
            saveAgentModelVariantForSession(sessionId, agentId, providerId, modelId, null);
            saveAgentModelReasoningEffortForSession(sessionId, agentId, providerId, modelId, effort);
        }
    }, [controlledSessionId, currentModelId, currentProviderId, currentSessionId, isReady, resolveInheritedVariantForModel, resolveLiveAgentName, saveAgentModelReasoningEffortForSession, saveAgentModelVariantForSession, selection, setCurrentReasoningEffort, setCurrentVariantOverride, tryApplyModelSelection]);

    const pickModel = (providerId: string, modelId: string, route?: string | null) => {
        try {
            const agentName = resolveLiveAgentName() ?? undefined;
            const result = route === undefined
                ? tryApplyModelSelection(providerId, modelId, agentName)
                : applyModelSelectionWithVariant(providerId, modelId, route, agentName);
            if (result !== 'applied') {
                if (result === 'provider-missing') {
                    console.error('[ModelControls] Provider not available for selection:', providerId);
                } else if (result === 'model-missing') {
                    console.error('[ModelControls] Model not available for selection:', { providerId, modelId });
                }
                return;
            }
            const targetId = selection ? controlledSessionId : currentSessionId;
            if (targetId) useSelectionStore.getState().pickSessionModel(targetId, providerId, modelId);
            if (!selection) {
                if (route === undefined) addRecentModel(providerId, modelId);
                setLastSelectedModel(providerId, modelId);
            }
            if (isMobile) {
                closeMobilePanel();
                focusComposer();
            } else {
                setModelMenuOpen(false);
            }
        } catch (error) {
            console.error('[ModelControls] Handle model change error:', error);
        }
    };

    const handleEffortKey = (event: React.KeyboardEvent, entry: ModelPair) => {
        const levels = getModelReasoningOptions(entry.providerId, entry.modelId);
        const current = entry.providerId === currentProviderId && entry.modelId === currentModelId ? selectedReasoningEffort : 'off';
        const next = stepEffort(levels, current ?? 'off', event.key);
        if (next === undefined) return false;
        event.preventDefault();
        event.stopPropagation();
        handleEffortSelect(next, entry.providerId, entry.modelId);
        return true;
    };

    const mobileRow = (providerId: string, model: Model) => {
        const { modelId } = model;
        const metadata = mergeModelMetadataWithLiveModel(providerId, model, getModelMetadata(providerId, modelId));
        const resolvedVariant = resolveModelVariantSelection(providerId, modelId);
        return {
            rowKey: modelRefInstanceKey(providerId, modelId),
            isSelected: providerId === currentProviderId && modelId === currentModelId,
            name: modelLabel(model),
            indicatorIcons: modelRowBadges(metadata, t),
            contextText: model.contextWindow ? formatTokens(model.contextWindow) + ' ctx' : null,
            variantOptions: getModelVariantOptions(providerId, modelId),
            resolvedVariant,
            variantLabel: model.variants.find((route) => route.variant === resolvedVariant)?.label ?? resolvedVariant ?? t('chat.modelControls.default'),
            pick: (variant: string | null | undefined) => pickModel(providerId, modelId, variant ?? null),
        };
    };

    const mobileVariantChoices = (target: ModelPair | null) => {
        const providerId = target?.providerId ?? currentProviderId;
        const modelId = target?.modelId ?? currentModelId;
        if (!providerId || !modelId) return null;
        const routes = findCatalogModel(providers, providerId, modelId)?.variants;
        if (!routes?.length) return null;
        return {
            routes,
            selectedVariant: resolveModelVariantSelection(providerId, modelId),
            pick: (variant: string | undefined) => {
                handleVariantSelect(variant, providerId, modelId);
                closeMobilePanel();
                focusComposer();
            },
        };
    };

    const mobileEffortChoices = () => {
        if (!currentProviderId || !currentModelId || !effortOptions.length) return null;
        return {
            levels: effortOptions,
            selected: selectedReasoningEffort,
            persistentUnavailable,
            pick: (effort: string) => {
                handleEffortSelect(effort);
                closeMobilePanel();
                focusComposer();
            },
        };
    };

    return {
        isMobile, isReady, selection, modelSelectionReady, readinessLabel,
        currentProviderId, currentModelId, currentModelDisplayName, providerDisplayName,
        modelLabelRef, isModelLabelTruncated, currentMetadata, details,
        effortOptions, selectedReasoningEffort, persistentUnavailable, handleEffortSelect,
        routeOptions, currentVariant, displayVariant, handleVariantSelect,
        isFavoriteModel, toggleFavoriteModel,
        desktop: {
            providers, hiddenModels, providerOrder, setProviderOrder, reorderFavoriteModel,
            desktopModelQuery, setDesktopModelQuery, isModelSelectorOpen, setModelMenuOpen, setModelSelectorOpen,
            handleModelMenuOpenChange, openAddProviderSettings, handleEffortKey, getModelReasoningOptions,
            pick: (entry: ModelPair) => pickModel(entry.providerId, entry.modelId),
        },
        mobile: {
            activeMobilePanel, setActiveMobilePanel, closeMobilePanel,
            visibleProviders, mobileRow, mobileVariantChoices, mobileEffortChoices,
        },
    };
};
