import { useCallback } from 'react';
import type { ModelPair } from '@/lib/messages/userModelChoice';
import { isDraftSessionId } from '@/lib/sessionIdentity';
import { useSelectionStore } from '@/sync/selection-store';
import { useDirectorySync } from '@/sync/sync-context';
import { useActiveRunModelSelection } from './useActiveRunModelSelection';

export const useSessionRecordModel = (sessionId: string | null | undefined, directory: string | null | undefined) => {
    const key = sessionId && !isDraftSessionId(sessionId) ? sessionId : null;
    const picked = useSelectionStore((state) => key ? state.getSessionModelPick(key) : null);
    const native = useDirectorySync(useCallback((state) => key ? state.snapshot[key]?.selection?.model : null, [key]), directory ?? undefined);
    const active = useActiveRunModelSelection({ sessionId: key, directory, enabled: Boolean(key) });
    return { model: picked ?? active ?? native ?? null, active };
};

export const captureComposerModelIntent = (sessionId: string | null | undefined, displayed: ModelPair) => {
    if (!sessionId || isDraftSessionId(sessionId)) return { keepSessionModel: false };
    const selections = useSelectionStore.getState();
    const picked = selections.getSessionModelPick(sessionId);
    if (!picked || picked.providerId !== displayed.providerId || picked.modelId !== displayed.modelId) {
        return { keepSessionModel: true };
    }
    return {
        keepSessionModel: false,
        settle: selections.captureSessionModelPickSettlement(sessionId, picked.providerId, picked.modelId),
    };
};
