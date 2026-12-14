import React from 'react';
import { toast } from '@/components/ui';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { addChangeIdToHead } from '@/lib/gitApi';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { setLinkedIssue } from '@/sync/session-metadata-actions';
import { buildLinkedIssue } from '@/lib/linkedIssues';
import { normalizePath } from '@/lib/pathNormalization';
import { useGitHubPrStatusStore } from '@/stores/useGitHubPrStatusStore';
import type { CreateChangeRequestInput, GitPushReviewIntent, SourceControlReadContext } from '@/lib/api/types';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { ChangeRequest } from '@/lib/source-control/types';
import { hasUnknownMutationOutcomeCode } from './sourceControlMutationOutcome';
import { useChangeIdPreflight } from './changeIdPreflight';
import { useBranchPush } from './useBranchPush';
import type { PullRequestSectionProps } from './PullRequestSection';
import type { PullRequestStatus } from './usePullRequestStatus';
import type { PullRequestDraft } from './usePullRequestDraft';

const linkCreatedChangeRequestToCurrentSession = (
  directory: string,
  changeRequest: { url: string; number: number; title: string },
) => {
  const { currentSessionId, getDirectoryForSession } = useSessionUIStore.getState();
  const sessionDirectory = currentSessionId ? getDirectoryForSession(currentSessionId) : null;
  if (!currentSessionId || !sessionDirectory || normalizePath(sessionDirectory) !== normalizePath(directory)) {
    return;
  }
  void setLinkedIssue(
    currentSessionId,
    sessionDirectory,
    buildLinkedIssue({ url: changeRequest.url, number: changeRequest.number, title: changeRequest.title, kind: 'pull', linkedAt: Date.now() }),
    true,
  ).catch(() => undefined);
};

let fallbackMutationKey = 0;

const createMutationKey = (): string => {
  const generated = globalThis.crypto?.randomUUID?.();
  if (generated) return generated;
  fallbackMutationKey += 1;
  return `source-control-${Date.now().toString(36)}-${fallbackMutationKey.toString(36)}`;
};

const createMutationSignature = (
  runtimeKey: string,
  context: SourceControlReadContext,
  details: Array<string | number | boolean | undefined>,
): string => JSON.stringify([
  'create',
  runtimeKey,
  context.provider,
  context.instance,
  context.directory,
  context.repositoryId,
  context.accountId,
  context.bindingRevision,
  context.primaryRemote,
  ...details,
]);

export function usePullRequestActions(
  { directory, branch, trackingBranch, ahead = 0 }: PullRequestSectionProps,
  request: PullRequestStatus,
  form: PullRequestDraft,
) {
  const {
    t, sourceControlCapabilities, status, statusProject, readContext, detectedUpstream, canShow, createByPush,
    error, prStatusKey, isMutationScopeCurrent, refresh, scheduleActionRefresh, reconcileUnknownOutcome,
  } = request;
  const { commitRangeBase, title, body, draft, topic, hashtags, privateChange, targetBaseBranch, useDetectedUpstream } = form;
  const { sourceControl } = useRuntimeAPIs();
  const confirmation = useConfirmDialog();
  const [isCreating, setIsCreating] = React.useState(false);
  const [changeIdRevision, setChangeIdRevision] = React.useState(0);

  const mutationKeysRef = React.useRef(new Map<string, { key: string; inFlight: boolean }>());

  const beginMutation = React.useCallback((signature: string): string | null => {
    const existing = mutationKeysRef.current.get(signature);
    if (existing?.inFlight) return null;
    if (existing) {
      existing.inFlight = true;
      return existing.key;
    }
    const key = createMutationKey();
    mutationKeysRef.current.set(signature, { key, inFlight: true });
    return key;
  }, []);

  const finishMutation = React.useCallback((signature: string, key: string, retain: boolean) => {
    const entry = mutationKeysRef.current.get(signature);
    if (!entry || entry.key !== key) return;
    if (retain) {
      entry.inFlight = false;
    } else {
      mutationKeysRef.current.delete(signature);
    }
  }, []);

  React.useEffect(() => () => {
    mutationKeysRef.current.clear();
  }, []);

  const needsPush = createByPush
    ? status?.localRevision?.uploadedAs === null
    : !trackingBranch || ahead > 0;
  const branchPush = useBranchPush(directory, branch);
  const changeIdPreflight = useChangeIdPreflight(directory, commitRangeBase, branch, createByPush && canShow, changeIdRevision);

  const createPr = React.useCallback(async () => {
    if (sourceControlCapabilities?.changeRequests !== true) {
      toast.error(t('gitView.pr.toast.createPrFailed'), { description: t('gitView.pr.capabilitiesUnavailable') });
      return;
    }
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      toast.error(t('gitView.pr.toast.titleRequired'));
      return;
    }

    const trimmedBase = targetBaseBranch.trim();
    if (!trimmedBase) {
      toast.error(t('gitView.pr.toast.baseBranchRequired'));
      return;
    }
    if (!useDetectedUpstream && trimmedBase === branch) {
      toast.error(t('gitView.pr.toast.baseMustDifferFromHead'));
      return;
    }
    const targetProject = useDetectedUpstream ? detectedUpstream : statusProject;
    if (!readContext || !targetProject) {
      toast.error(t('gitView.pr.toast.createPrFailed'), { description: error ?? t('gitView.pr.statusUnavailable') });
      return;
    }

    if (needsPush) {
      setIsCreating(true);
      const pushed = await branchPush.push();
      if (!pushed) {
        setIsCreating(false);
        return;
      }
    }

    const capturedRuntimeKey = getRuntimeKey();
    const capturedStatusKey = prStatusKey;
    const target = { owner: targetProject.owner, name: targetProject.name };
    const payloadBody = body.trim() ? body : undefined;
    const remote = useDetectedUpstream ? undefined : readContext.primaryRemote;
    const headRemote = useDetectedUpstream ? readContext.primaryRemote : undefined;
    const signature = createMutationSignature(capturedRuntimeKey, readContext, [
      target.owner, target.name, branch, trimmedBase, trimmedTitle, payloadBody, draft, remote, headRemote,
    ]);
    const idempotencyKey = beginMutation(signature);
    if (!idempotencyKey) {
      setIsCreating(false);
      return;
    }
    setIsCreating(true);
    let retainMutationKey = false;
    let mutationSettled = false;
    try {
      const payload: CreateChangeRequestInput = {
        ...readContext,
        idempotencyKey,
        target: { project: target, head: branch, base: trimmedBase },
        title: trimmedTitle,
        draft,
      };
      if (payloadBody !== undefined) payload.body = payloadBody;
      if (remote) payload.remote = remote;
      if (headRemote) payload.headRemote = headRemote;
      const receipt = await sourceControl.changeRequestCreate(payload);
      mutationSettled = true;
      finishMutation(signature, idempotencyKey, false);
      if (!isMutationScopeCurrent(capturedRuntimeKey, capturedStatusKey)) return;
      if (receipt.result.stacked === false) {
        toast.warning(t('stacks.toast.createdNotStacked'), { description: t('stacks.toast.createdNotStackedDescription', { base: trimmedBase }) });
      } else {
        toast.success(t(receipt.result.stacked ? 'stacks.toast.createdStacked' : 'gitView.pr.toast.prCreated'));
      }
      await refresh({ force: true });
      if (!isMutationScopeCurrent(capturedRuntimeKey, capturedStatusKey)) return;
      const created = useGitHubPrStatusStore.getState().entries[capturedStatusKey]?.status;
      const createdChangeRequest = created?.changeRequest ?? created?.pr;
      if (createdChangeRequest && createdChangeRequest.number === receipt.target.number) {
        linkCreatedChangeRequestToCurrentSession(directory, createdChangeRequest);
      }
      scheduleActionRefresh(capturedRuntimeKey, capturedStatusKey);
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      retainMutationKey = hasUnknownMutationOutcomeCode(error);
      const message = error.message;
      toast.error(t('gitView.pr.toast.createPrFailed'), { description: message });
      if (retainMutationKey) await reconcileUnknownOutcome(error, capturedRuntimeKey, capturedStatusKey);
    } finally {
      if (!mutationSettled) finishMutation(signature, idempotencyKey, retainMutationKey);
      setIsCreating(false);
    }
  }, [beginMutation, body, branch, branchPush, detectedUpstream, directory, draft, error, finishMutation, isMutationScopeCurrent, needsPush, prStatusKey, readContext, reconcileUnknownOutcome, refresh, scheduleActionRefresh, sourceControl, sourceControlCapabilities?.changeRequests, statusProject, targetBaseBranch, title, useDetectedUpstream, t]);

  const pushForReview = async () => {
    const target = targetBaseBranch.trim();
    if (!target) {
      toast.error(t('gitView.pr.toast.baseBranchRequired'));
      return;
    }
    const review: GitPushReviewIntent = { target, wip: draft, private: privateChange };
    if (topic.trim()) review.topic = topic.trim();
    const hashtagValues = hashtags.split(/[\s,]+/).filter(Boolean);
    if (hashtagValues.length > 0) review.hashtags = hashtagValues;
    setIsCreating(true);
    try {
      const pushed = await branchPush.pushForReview(review);
      if (!pushed) return;
      toast.success(t('gitView.change.push.toast.pushed'));
      await refresh({ force: true });
    } finally {
      setIsCreating(false);
    }
  };

  const uploadPatchset = async (change: ChangeRequest) => {
    setIsCreating(true);
    try {
      if (!await branchPush.pushForReview({ target: change.base })) return;
      toast.success(t('gitView.change.push.toast.uploaded'));
      await refresh({ force: true });
    } finally {
      setIsCreating(false);
    }
  };

  const addChangeId = async () => {
    const tip = changeIdPreflight?.status === 'ready' ? changeIdPreflight.tip : null;
    if (!tip) return;
    const approved = await confirmation.confirm({
      title: t('gitView.change.changeId.confirmTitle'),
      message: t('gitView.change.changeId.confirmMessage'),
      action: t('gitView.change.changeId.add'),
    });
    if (!approved) return;
    try {
      await addChangeIdToHead(directory, tip);
      toast.success(t('gitView.change.changeId.toast.added'));
      // The amend rewrote the branch tip; the change's own read follows it.
      await refresh({ force: true });
    } catch (e) {
      toast.error(t('gitView.change.changeId.toast.failed'), { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setChangeIdRevision((value) => value + 1);
    }
  };

  const isConnected = Boolean(status?.connected);
  const createDisabled = isCreating || !isConnected || sourceControlCapabilities?.changeRequests !== true
    || !targetBaseBranch.trim() || (!useDetectedUpstream && targetBaseBranch.trim() === branch);
  const pushForReviewDisabled = isCreating || !isConnected || !targetBaseBranch.trim()
    || changeIdPreflight?.status !== 'ready' || changeIdPreflight.commits === 0 || changeIdPreflight.missing !== 'none';

  return {
    branchPush, confirmation, changeIdPreflight, isCreating, needsPush, createPr, createDisabled,
    pushForReview, pushForReviewDisabled, uploadPatchset, addChangeId,
  };
}

export type PullRequestActions = ReturnType<typeof usePullRequestActions>;
