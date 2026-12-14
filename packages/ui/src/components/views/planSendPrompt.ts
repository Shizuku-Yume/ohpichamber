import type { MagicPromptSnapshot } from '@/lib/magicPrompts';
import type { SavedProjectPlanTarget } from '@/lib/projectContextApi';
import { getRuntimeSwitchRevision } from '@/lib/runtime-switch';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useUIStore } from '@/stores/useUIStore';
import { useSessionUIStore } from '@/sync/session-ui-store';

export type PlanSendAction = 'improve' | 'implement';

type PlanToSend = { title: string; path: string | null; content: string };

type PlanSendPrompt = { visiblePrompt: string; planSubstance: string };

const PLAN_WITHOUT_FILE_NOTE = 'The plan is not stored as a file in the repository and has no file path. Its full current contents follow below this note and are the source of truth for the plan. Where the instructions above refer to the plan file, treat the plan as stored in OhPiChamber project knowledge (it is edited through the OhPiChamber UI): propose plan revisions as plan text in the chat rather than editing a file.';

export const renderPlanSendPrompt = (prompts: MagicPromptSnapshot, action: PlanSendAction, plan: PlanToSend): PlanSendPrompt => {
  const visiblePrompt = prompts.render(
    action === 'improve' ? 'plan.improve.visible' : 'plan.implement.visible',
    { plan_title: plan.title },
  );
  const instructionsText = prompts.render(
    action === 'improve' ? 'plan.improve.instructions' : 'plan.implement.instructions',
    { plan_title: plan.title, plan_path: plan.path ?? '' },
  );
  const planSubstance = plan.path
    ? instructionsText
    : [instructionsText, '', PLAN_WITHOUT_FILE_NOTE, '', plan.content].join('\n');
  return { visiblePrompt, planSubstance };
};

export type ParallelPlan = SavedProjectPlanTarget & {
  draftId: number;
  isCurrentRuntime: () => boolean;
};

type ComposerRequest = NonNullable<ReturnType<typeof useUIStore.getState>['parallelComposerRequest']>;
const planRequests = new WeakMap<ComposerRequest, ParallelPlan>();

export const planForRequest = (request: ComposerRequest): ParallelPlan | undefined => planRequests.get(request);

export const isCurrentPlanDraft = (plan: ParallelPlan): boolean => {
  const draft = useSessionUIStore.getState().newSessionDraft;
  return plan.isCurrentRuntime() && draft.open && draft.target === 'project' && draft.draftId === plan.draftId
    && draft.selectedProjectId === plan.projectRef.id && draft.directoryOverride === plan.projectRef.path
    && useProjectsStore.getState().projects.some(({ id, path }) => id === plan.projectRef.id && path === plan.projectRef.path);
};

export const openPlanInParallelComposer = (prompts: MagicPromptSnapshot, plan: PlanToSend, target: SavedProjectPlanTarget): boolean => {
  const { projectRef } = target;
  const ui = useUIStore.getState();
  if (ui.isMobile || !useProjectsStore.getState().projects.some(({ id, path }) => id === projectRef.id && path === projectRef.path)) return false;
  const { visiblePrompt, planSubstance } = renderPlanSendPrompt(prompts, 'implement', plan);
  const runtimeRevision = getRuntimeSwitchRevision();
  const isCurrentRuntime = () => runtimeRevision === getRuntimeSwitchRevision();
  ui.closeMainSurfaces();
  useSessionUIStore.getState().openNewSessionDraft({
    target: 'project', selectedProjectId: projectRef.id, directoryOverride: projectRef.path,
  });
  const scope = { ...target, draftId: useSessionUIStore.getState().newSessionDraft.draftId, isCurrentRuntime };
  if (!isCurrentPlanDraft(scope)) return false;
  ui.requestParallelComposer(`${visiblePrompt}\n\n${planSubstance}`);
  const request = useUIStore.getState().parallelComposerRequest;
  if (!request) return false;
  planRequests.set(request, scope);
  return true;
};
