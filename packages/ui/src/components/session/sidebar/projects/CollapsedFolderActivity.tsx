import type React from 'react';
import type { SessionNode } from '../types';
import { useCollapsedSessionActivityState } from '../sessions/collapsedActivityState';

export const CollapsedFolderActivity: React.FC<{
  nodes: SessionNode[];
  children: (state: ReturnType<typeof useCollapsedSessionActivityState>) => React.ReactNode;
}> = ({ nodes, children }) => children(useCollapsedSessionActivityState({ nodes }));
