import React from 'react';

import { useMobileAppActions } from '@/apps/mobileAppContext';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

export type TurnDiffTarget = {
    directory: string | null;
    file: string;
    sessionId: string | null;
    turnId?: string;
};
export function useOpenTurnDiff() {
    const isMobile = useUIStore((state) => state.isMobile);
    const navigateToDiff = useUIStore((state) => state.navigateToDiff);
    const openContextDiff = useUIStore((state) => state.openContextDiff);
    const setPendingTurnDiffFile = useUIStore((state) => state.setPendingTurnDiffFile);
    const mobileActions = useMobileAppActions();

    return React.useCallback(({ directory, file, sessionId, turnId }: TurnDiffTarget) => {
        if (mobileActions) {
            mobileActions.openChanges({ diffPath: file, scope: 'turn', turnId, sessionId, directory });
            return;
        }

        setPendingTurnDiffFile({ file, sessionId, turnId, panelSessionId: useSessionUIStore.getState().currentSessionId });
        if (!isMobile && directory) {
            openContextDiff(directory, file, false, 'turn');
            return;
        }

        navigateToDiff(file, false, 'turn');
    }, [isMobile, mobileActions, navigateToDiff, openContextDiff, setPendingTurnDiffFile]);
}
