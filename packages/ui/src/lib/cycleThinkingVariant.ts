import { useConfigStore } from '@/stores/useConfigStore';
import { useSelectionStore, ROOT_SELECTION_AGENT } from '@/sync/selection-store';
import { getModelThinkingLevels, nextThinkingLevel, getReasoningEffortLevels, resolveThinkingLevel } from '@/lib/modelThinkingLevels';

export const cycleThinkingVariant = (sessionId: string | null | undefined): boolean => {
  const state = useConfigStore.getState();
  if (!state.providersLoaded) return false;
  const model = state.getCurrentModel();
  const levels = getModelThinkingLevels(model);
  if (levels.length === 0) return false;

  const usesEfforts = getReasoningEffortLevels(model).length > 0;
  if (usesEfforts) {
    const { currentAgentName, currentProviderId, currentModelId } = state;
    const selections = useSelectionStore.getState();
    const agent = (sessionId ? selections.getSessionAgentSelection(sessionId) : null) ?? currentAgentName ?? ROOT_SELECTION_AGENT;
    const saved = sessionId
      ? selections.getAgentModelReasoningEffortForSession(sessionId, agent, currentProviderId, currentModelId)
      : undefined;
    const current = resolveThinkingLevel(levels, [
      saved ?? state.currentReasoningEffort,
      model?.defaultReasoningEffort,
      state.settingsDefaultReasoningEffort,
    ]);
    const next = nextThinkingLevel(levels, current);
    if (next === undefined) return false;
    state.setCurrentReasoningEffort(next);
    state.setCurrentVariantOverride(null, state.currentVariantSelection.inherited);
    if (sessionId && currentProviderId && currentModelId) {
      selections.pickSessionModel(sessionId, currentProviderId, currentModelId);
      selections.saveAgentModelVariantForSession(sessionId, agent, currentProviderId, currentModelId, null);
      selections.saveAgentModelReasoningEffortForSession(sessionId, agent, currentProviderId, currentModelId, next);
    }
    return true;
  }

  const nextVariantOverride = state.cycleCurrentVariant();
  const { currentAgentName, currentProviderId, currentModelId } = useConfigStore.getState();
  if (sessionId && currentProviderId && currentModelId) {
    useSelectionStore.getState().pickSessionModel(sessionId, currentProviderId, currentModelId);
    useSelectionStore.getState().saveAgentModelVariantForSession(
      sessionId,
      currentAgentName ?? ROOT_SELECTION_AGENT,
      currentProviderId,
      currentModelId,
      nextVariantOverride,
    );
  }
  return true;
};
