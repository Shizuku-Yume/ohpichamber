import React from 'react';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useUIStore } from '@/stores/useUIStore';
import type { SessionNode } from '../types';
import { collectHiddenRowSessionIds } from './sessionNodeItemUtils';

export function useShowsOpenHiddenSession(
  node: SessionNode,
  isExpanded: boolean,
  showSubagentSessions: boolean,
): boolean {
  const hiddenSessionIds = React.useMemo(
    () => collectHiddenRowSessionIds(node, isExpanded, showSubagentSessions),
    [isExpanded, node, showSubagentSessions],
  );
  const runOverviewOpen = useUIStore((state) => state.runOverviewKey !== null);
  return useSessionUIStore((state) => (
    !runOverviewOpen && state.currentSessionId !== null && hiddenSessionIds.has(state.currentSessionId)
  ));
}
