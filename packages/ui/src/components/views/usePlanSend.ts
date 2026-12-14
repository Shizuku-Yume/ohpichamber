import { toast } from '@/components/ui/toast';
import React from 'react';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { createSessionWithDraftLifecycle } from '@/sync/draft-materialize';
import { submitSessionMessage } from '@/sync/draft-submit';
import { resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';
import { useSelectionStore } from '@/sync/selection-store';
import { useSessionGoalArmStore } from '@/stores/useSessionGoalArmStore';
import { useUIStore } from '@/stores/useUIStore';
import { generateBranchName } from '@/lib/git/branchNameGenerator';
import { createWorktreeSessionForNewBranch } from '@/lib/worktreeSessionCreator';
import type { TodoSendExecution } from '@/components/session/todoSendExecution';
import { loadMagicPrompts } from '@/lib/magicPrompts';
import { useI18n } from '@/lib/i18n';
import type { ProjectRef } from '@/lib/projectContextApi';
import { getRuntimeKey, getRuntimeSwitchRevision } from '@/lib/runtime-switch';
import { openPlanInParallelComposer, renderPlanSendPrompt, type PlanSendAction } from './planSendPrompt';

type PlanSendTarget = 'session' | 'worktree';

type PendingPlanSend = {
  action: PlanSendAction;
  target: PlanSendTarget;
};

type SendInput = {
  canCreateWorktree: boolean;
  content: string;
  currentProjectRef: ProjectRef | null;
  isManagedChatPlan: boolean;
  onNavigatedToChat?: () => void;
  resolvedPath: string | null;
  savedPlanId: string | null;
  savedPlanProjectRef: ProjectRef | null;
  sendPromptTitle: string;
};

export function usePlanSend({
  canCreateWorktree, content, currentProjectRef, isManagedChatPlan, onNavigatedToChat,
  resolvedPath, savedPlanId, savedPlanProjectRef, sendPromptTitle,
}: SendInput) {
  const { t } = useI18n();
  const setCurrentSession = useSessionUIStore((state) => state.setCurrentSession);
  const setSessionSwitcherOpen = useUIStore((state) => state.setSessionSwitcherOpen);
  const [pendingPlanSend, setPendingPlanSend] = React.useState<PendingPlanSend | null>(null);
  const [isPlanSendSubmitting, setIsPlanSendSubmitting] = React.useState(false);

  const routeToChat = React.useCallback(() => {
    setSessionSwitcherOpen(false);
    onNavigatedToChat?.();
  }, [onNavigatedToChat, setSessionSwitcherOpen]);

  const handleConfirmPlanSend = React.useCallback(
    async (execution: TodoSendExecution) => {
      // A saved plan sends against its own project — the one it is stored
      // under — not against whatever directory the viewer is currently in.
      // For filesystem plans those are the same directory.
      const sendTargetProject = savedPlanProjectRef ?? currentProjectRef;
      if (!sendTargetProject || !pendingPlanSend || isManagedChatPlan) {
        return;
      }
      const runtimeKey = getRuntimeKey();
      const revision = getRuntimeSwitchRevision();
      const assertOwner = () => {
        if (getRuntimeKey() !== runtimeKey || getRuntimeSwitchRevision() !== revision) throw new Error('Runtime changed');
      };

      setIsPlanSendSubmitting(true);

      try {
        routeToChat();

        let sessionId: string | null = null;
        let directoryHint: string | null = sendTargetProject.path;

        if (pendingPlanSend.target === 'worktree') {
          if (!canCreateWorktree) {
            return;
          }
          const created = await createWorktreeSessionForNewBranch(sendTargetProject.path, generateBranchName(), undefined, {
            providerId: execution.providerID, modelId: execution.modelID, variant: execution.variant || undefined,
          });
          assertOwner();
          if (!created?.id) {
            return;
          }
          sessionId = created.id;
          directoryHint = created.directory;
        } else {
          const sessionResult = await createSessionWithDraftLifecycle(undefined, sendTargetProject.path, undefined, undefined, {
            model: { providerId: execution.providerID, modelId: execution.modelID },
            variant: execution.variant || undefined,
          });
          assertOwner();
          if (!sessionResult?.sessionId) {
            return;
          }
          sessionId = sessionResult.sessionId;
          directoryHint = resolveGlobalSessionDirectory(sessionResult) ?? sendTargetProject.path;
        }

        if (!sessionId) {
          return;
        }
        const prompts = await loadMagicPrompts(directoryHint);
        assertOwner();
        const { visiblePrompt, planSubstance } = renderPlanSendPrompt(prompts, pendingPlanSend.action, {
          title: sendPromptTitle, path: resolvedPath, content,
        });
        const syntheticParts = [{ synthetic: true as const, text: planSubstance }];

        const selectionState = useSelectionStore.getState();
        selectionState.saveSessionModelSelection(sessionId, execution.providerID, execution.modelID);

        setCurrentSession(sessionId, directoryHint);
        // "Run as goal" uses the composer's arm mechanism. Set it either way
        // so an unrelated armed flag cannot leak into this plan send. OMP
        // receives the full plan objective before the first prompt; the
        // prompt carries the plan text or points to its source file.
        const goalObjective = execution.runAsGoal === true
          ? [
            `Implement the plan "${sendPromptTitle}" end-to-end${resolvedPath ? ` (plan file: ${resolvedPath})` : ' (the full plan follows)'}.`,
            resolvedPath
              ? 'Re-read that file for full details — it is the source of truth.'
              : 'The full plan follows in this message and is the source of truth.',
            '',
            content,
          ].join('\n')
          : null
        useSessionGoalArmStore.getState().setArmed(execution.runAsGoal === true, goalObjective, true);
        await submitSessionMessage(
          visiblePrompt,
          execution.providerID,
          execution.modelID,
          null,
          undefined,
          undefined,
          syntheticParts,
          execution.variant || undefined,
          undefined,
          { target: { runtimeKey, sessionId, directory: directoryHint }, runtimeRevision: revision },
        );
        assertOwner();

        setPendingPlanSend(null);
      } finally {
        setIsPlanSendSubmitting(false);
      }
    },
    [canCreateWorktree, content, currentProjectRef, isManagedChatPlan, pendingPlanSend, resolvedPath, routeToChat, savedPlanProjectRef, sendPromptTitle, setCurrentSession]
  );

  const openRevision = React.useRef(0);
  React.useEffect(() => () => { openRevision.current += 1; }, [savedPlanProjectRef, savedPlanId, content]);
  const openParallel = React.useCallback(async () => {
    if (!savedPlanProjectRef || !savedPlanId || isManagedChatPlan || !content.trim()) return;
    const runtimeRevision = getRuntimeSwitchRevision();
    const current = () => runtimeRevision === getRuntimeSwitchRevision();
    const revision = ++openRevision.current;
    try {
      const prompts = await loadMagicPrompts(savedPlanProjectRef.path);
      if (!current() || openRevision.current !== revision) return;
      const opened = openPlanInParallelComposer(prompts, { title: sendPromptTitle, path: null, content }, {
        projectRef: savedPlanProjectRef, planId: savedPlanId,
      });
      if (opened) routeToChat();
      else toast.error(t('multirun.launcher.project.empty'));
    } catch (error) {
      if (current() && openRevision.current === revision) {
        toast.error(t('chat.parallel.toast.failed'), { description: error instanceof Error ? error.message : undefined });
      }
    }
  }, [content, isManagedChatPlan, routeToChat, savedPlanId, savedPlanProjectRef, sendPromptTitle, t]);

  return { handleConfirmPlanSend, isPlanSendSubmitting, openParallel, pendingPlanSend, setPendingPlanSend };
}
