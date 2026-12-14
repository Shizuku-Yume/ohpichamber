import React from 'react';
import { buildMultiRunIndex, readMultiRunIdentityWith } from '@/lib/multirun/runs';
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';

import { toast } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { resolveProjectContextId, type ProjectPlanLink, type ProjectRef } from '@/lib/projectContextApi';
import { openSessionLink } from '@/lib/router/openSessionFromRoute';
import { useProjectContextStore } from '@/stores/useProjectContextStore';
import { holdOpenPlan } from './openPlanViews';
import { planDeleteKey, scheduleKnowledgeDelete } from './pendingKnowledgeDeletes';

const openPlanSession = (sessionId: string) => {
  const { activeSessions, archivedSessions } = useGlobalSessionsStore.getState();
  const linked = activeSessions.find((session) => session.sessionId === sessionId)
    ?? archivedSessions.find((session) => session.sessionId === sessionId);
  const scope: Parameters<typeof readMultiRunIdentityWith>[1] = (session) => (
    useSessionWorktreeStore.getState().worktreeMetadata.get(session.sessionId)?.projectDirectory
    ?? resolveGlobalSessionDirectory(session) ?? session.workspaceId
  );
  const key = linked && readMultiRunIdentityWith(linked, scope)?.key;
  if (key && buildMultiRunIndex(activeSessions, scope).runs.has(key)) {
    useUIStore.getState().setRunOverviewKey(key);
    return;
  }
  const kept = key ? activeSessions.find((session) => (
    !session.parentSessionId && readMultiRunIdentityWith(session, scope)?.key === key
  )) : null;
  void openSessionLink(kept?.sessionId ?? sessionId, null);
};

type PlanAction = {
  id: 'open-session' | 'move' | 'delete';
  label: string;
  hint?: string;
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

export const usePlanActions = (
  projectRef: ProjectRef,
  onMoved?: (projectId: string, previousId: string, movedId: string) => void,
) => {
  const { t } = useI18n();
  const movePlan = useProjectContextStore((state) => state.movePlan);
  const removePlan = useProjectContextStore((state) => state.deletePlan);
  const [movingPlanId, setMovingPlanId] = React.useState<string | null>(null);

  const handleMove = React.useCallback(async (plan: ProjectPlanLink) => {
    if (movingPlanId) return;
    setMovingPlanId(plan.id);
    try {
      const projectId = resolveProjectContextId(projectRef);
      const held = await holdOpenPlan(projectId, plan.id);
      try {
        if (!held.saved) {
          toast.error(t('rightSidebar.contextNotesTodo.toast.movePlanFailed'), { description: t('rightSidebar.contextNotesTodo.toast.movePlanUnsaved') });
          return;
        }
        const movedId: unknown = await movePlan(projectRef, plan.id, plan.source === 'shared' ? 'unshare' : 'share');
        if (typeof movedId === 'string') {
          onMoved?.(projectId, plan.id, movedId);
        } else {
          const detail = useProjectContextStore.getState().getEntry(projectRef).error;
          toast.error(t('rightSidebar.contextNotesTodo.toast.movePlanFailed'), detail ? { description: detail } : undefined);
        }
      } finally {
        held.release();
      }
    } finally {
      setMovingPlanId(null);
    }
  }, [movePlan, movingPlanId, onMoved, projectRef, t]);

  const handleDelete = React.useCallback((planId: string) => {
    scheduleKnowledgeDelete({
      key: planDeleteKey(projectRef, planId),
      message: t('rightSidebar.contextNotesTodo.deleted.plan'),
      undoLabel: t('rightSidebar.contextNotesTodo.undo'),
      run: () => removePlan(projectRef, planId),
      onFailure: () => toast.error(t('rightSidebar.contextNotesTodo.toast.deletePlanFailed')),
    });
  }, [projectRef, removePlan, t]);

  const actionsFor = React.useCallback((plan: ProjectPlanLink, options?: { onDeleted?: () => void }): PlanAction[] => {
    const shared = plan.source === 'shared';
    const sessionId = plan.session?.sessionId;
    return [
      ...(sessionId ? [{
        id: 'open-session' as const,
        label: t('rightSidebar.contextNotesTodo.plans.session.open'),
        onSelect: () => openPlanSession(sessionId),
      }] : []),
      {
        id: 'move',
        label: shared
          ? t('rightSidebar.contextNotesTodo.plans.menu.makePersonal')
          : t('rightSidebar.contextNotesTodo.plans.menu.share'),
        hint: shared
          ? t('rightSidebar.contextNotesTodo.plans.makePersonal')
          : t('rightSidebar.contextNotesTodo.plans.share'),
        disabled: movingPlanId === plan.id,
        onSelect: () => void handleMove(plan),
      },
      {
        id: 'delete',
        label: t('rightSidebar.contextNotesTodo.plans.deletePlan'),
        destructive: true,
        onSelect: () => {
          options?.onDeleted?.();
          handleDelete(plan.id);
        },
      },
    ];
  }, [handleDelete, handleMove, movingPlanId, t]);

  return { actionsFor, movingPlanId };
};
