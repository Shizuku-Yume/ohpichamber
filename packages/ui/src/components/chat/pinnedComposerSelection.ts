import React from 'react';
import type { Session } from '@ohpichamber/agent-contract';
import { ROOT_SELECTION_AGENT, useSelectionStore } from '@/sync/selection-store';

export type ComposerModelSelection = {
    agent: string | undefined;
    model: { providerId: string; modelId: string } | null;
    variant: string | null | undefined;
    reasoningEffort?: string;
};

export const resolvePinnedComposerSelection = ({ savedAgent, savedModel, savedVariant, savedReasoningEffort, sessionModel }: {
    sessionModel?: ComposerModelSelection['model'];
    savedAgent: string | null;
    savedModel: { providerId: string; modelId: string } | null;
    savedVariant: string | null | undefined;
    savedReasoningEffort?: string;
    record?: Session;
}): ComposerModelSelection => ({
    agent: savedAgent ?? undefined,
    model: sessionModel ?? savedModel,
    variant: savedVariant,
    reasoningEffort: savedReasoningEffort,
});

export const usePinnedComposerSelection = ({ enabled, sessionId, sessionModel }: {
    enabled: boolean;
    sessionId: string | null;
    sessionModel: ComposerModelSelection['model'];
}): ComposerModelSelection | null => {
    const key = enabled ? sessionId : null;
    const savedAgent = useSelectionStore((state) => (key ? state.sessionAgentSelections.get(key) ?? null : null));
    const savedModel = useSelectionStore((state) => (key ? state.sessionModelSelections.get(key) ?? null : null));
    const base = resolvePinnedComposerSelection({ savedAgent, savedModel, savedVariant: undefined, sessionModel });
    const savedVariant = useSelectionStore((state) => (key && base.model
        ? state.getAgentModelVariantForSession(key, base.agent ?? ROOT_SELECTION_AGENT, base.model.providerId, base.model.modelId)
        : undefined));
    const savedReasoningEffort = useSelectionStore((state) => (key && base.model
        ? state.getAgentModelReasoningEffortForSession(key, base.agent ?? ROOT_SELECTION_AGENT, base.model.providerId, base.model.modelId)
        : undefined));
    const { agent, model, variant, reasoningEffort } = resolvePinnedComposerSelection({ savedAgent, savedModel, savedVariant, savedReasoningEffort, sessionModel });
    const providerId = model?.providerId;
    const modelId = model?.modelId;
    return React.useMemo(() => {
        if (!key) return null;
        return {
            agent,
            model: providerId && modelId ? { providerId, modelId } : null,
            variant,
            reasoningEffort,
        };
    }, [agent, key, modelId, providerId, reasoningEffort, variant]);
};
