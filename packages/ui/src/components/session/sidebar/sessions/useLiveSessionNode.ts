import React from 'react';
import { useSidebarSession } from './pendingSidebarEdits';

import { useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import type { SessionNode } from '../types';

export const useLiveSessionNode = (node: SessionNode): SessionNode => {
  const sessionId = node.session.sessionId;
  const live = useGlobalSessionsStore(React.useCallback((state) => state.entityById.get(sessionId), [sessionId]));
  const session = useSidebarSession(live ?? node.session);
  return React.useMemo(() => (session !== node.session ? { ...node, session } : node), [session, node]);
};
