import React from 'react';
import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useSubagentsStore } from '@/stores/useSubagentsStore';

export const useSubagentCostHydration = (sessionId: string | null): void => {
  const hasChildren = useGlobalSessionsStore((state) => (
    sessionId !== null && (state.structure.activeChildrenByParentId.get(sessionId)?.length ?? 0) > 0
  ));
  const hasSubagents = useSubagentsStore((state) => (
    sessionId !== null && (state.byParent[sessionId]?.length ?? 0) > 0
  ));
  React.useEffect(() => {
    if (!sessionId || (!hasChildren && !hasSubagents)) return;
    void useSubagentsStore.getState().hydrateParent(sessionId);
  }, [hasChildren, hasSubagents, sessionId]);
};
