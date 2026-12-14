import React from 'react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { openExternalUrl } from '@/lib/url';
import { useDeviceInfo } from '@/lib/device';
import { Icon } from '@/components/icon/Icon';
import type { PullRequestSource } from '@/lib/diff/pullRequestDiff';
import { useUIStore } from '@/stores/useUIStore';
import { useOpenSourceControlSettings } from '@/hooks/useOpenSourceControlSettings';
import { useWalkthroughStore } from '@/stores/useWalkthroughStore';
import { SourceControlAccountControl } from '@/components/sourceControl/SourceControlAccountControl';
import { type SourceControlStatus } from '@/stores/useGitHubPrStatusStore';
import { formatChangeRequestReference } from '@/lib/source-control/providers/terminology';
import { useSourceControlProviderRegistry } from '@/lib/source-control/providers/registry';
import type { ChangeRequest } from '@/lib/source-control/types';
import { prVisualStateOf, type PrVisualState } from '@/lib/source-control/prVisualState';
import { BranchPullRequestPreview } from './BranchPullRequestPreview';
import { ButtonTooltip } from '@/components/ui/action-toolbar';
import { joinProjectPath } from '@/lib/source-control/projectPath';
import { usePullRequestStatus } from './usePullRequestStatus';
import { usePullRequestDraft } from './usePullRequestDraft';
import { usePullRequestActions } from './usePullRequestActions';
import { PullRequestCreateForm } from './PullRequestCreateForm';
import type { IconName } from '@/components/icon/icons';

const statusColor = (state: string | undefined | null): string => {
  switch (state) {
    case 'success':
      return 'bg-[color:var(--status-success)]';
    case 'failure':
      return 'bg-[color:var(--status-error)]';
    case 'pending':
      return 'bg-[color:var(--status-warning)]';
    default:
      return 'bg-muted-foreground/40';
  }
};

const getPrVisualState = (status: SourceControlStatus | null): PrVisualState | null => {
  const pr = status?.changeRequest ?? status?.pr;
  if (!pr) {
    return null;
  }
  return prVisualStateOf({
    state: pr.state,
    draft: pr.draft,
    checksState: (status?.ci?.summary ?? status?.checks)?.state,
    mergeable: pr.mergeable,
    mergeableState: pr.mergeableState,
  });
};

export interface PullRequestSectionProps {
  directory: string;
  branch: string;
  baseBranch: string;
  trackingBranch?: string;
  ahead?: number;
  remoteBranches?: string[];
  onGeneratedDescription?: () => void;
}

export const PullRequestSection: React.FC<PullRequestSectionProps> = (props) => {
  const { directory, branch, trackingBranch, ahead = 0 } = props;
  const request = usePullRequestStatus(props);
  const form = usePullRequestDraft(props, request);
  const actions = usePullRequestActions(props, request, form);
  const {
    t, repositoryHost, descriptorOf, createByPush, binding, readContext, hostAuthChecked, sourceControlAuthChecked,
    selectedRemoteName, detectedUpstream, canShow, capabilitiesUnavailable, retryCapabilities, status, pr,
    statusProject, statusIdentity, livePr, isHistoricalPr, checks, error, isLoading, isInitialStatusResolved,
    isManualRefreshing, refreshManually, refresh,
  } = request;
  const { targetBaseBranch, useDetectedUpstream } = form;
  const { branchPush, isCreating, needsPush, uploadPatchset } = actions;
  const providersById = useSourceControlProviderRegistry((state) => state.byId);
  const descriptorRegistered = (provider: string) => providersById.has(provider);
  const openSourceControlSettings = useOpenSourceControlSettings();
  const { isMobile, hasTouchInput, screenWidth } = useDeviceInfo();
  const openContextPanelTab = useUIStore((state) => state.openContextPanelTab);
  const requestWalkthroughTarget = useWalkthroughStore((state) => state.requestTarget);
  const showWalkthroughAction = !isMobile && screenWidth >= 768;

  const containerClassName = 'border-0 bg-transparent rounded-none px-4 py-3';

  if (!canShow) {
    return (
      <section className={containerClassName}>
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="min-w-0 typography-meta text-muted-foreground">
            {t('gitView.pullRequest.availableOnFeatureBranches')}
          </div>
          {repositoryHost ? <SourceControlAccountControl identity={repositoryHost} /> : null}
        </div>
      </section>
    );
  }

  const liveChangeRequest: ChangeRequest | null = status?.changeRequest && status.changeRequest.state === 'open'
    ? status.changeRequest
    : livePr && statusProject && statusIdentity
      ? {
        ...statusIdentity,
        id: `${joinProjectPath(statusProject.owner, statusProject.name)}#${livePr.number}`,
        number: livePr.number,
        project: { ...statusIdentity, id: statusProject.id, owner: statusProject.owner, name: statusProject.name, url: statusProject.url ?? '' },
        title: livePr.title,
        body: livePr.body,
        url: livePr.url,
        state: livePr.state,
        draft: livePr.draft,
        base: livePr.base,
        head: livePr.head,
        headSha: livePr.headSha,
        mergeable: livePr.mergeable,
        mergeableState: livePr.mergeableState,
      }
      : null;
  if (liveChangeRequest && readContext) {
    const preview = (
      <BranchPullRequestPreview
        directory={directory}
        context={readContext}
        changeRequest={liveChangeRequest}
        onChanged={() => refresh({ force: true, silent: true, markInitialResolved: true })}
        statusStack={status?.stack}
      />
    );
    if (!(createByPush && needsPush)) return <div className="h-full min-h-0">{preview}</div>;
    const nextPatchset = liveChangeRequest.revisionNumber !== undefined ? liveChangeRequest.revisionNumber + 1 : null;
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-edge-muted px-4 py-2">
          <Icon name="arrow-up" className="size-3.5 shrink-0 text-[var(--status-warning)]" />
          <span className="min-w-0 flex-1 truncate typography-micro text-muted-foreground">{t('gitView.change.push.notUploaded')}</span>
          <ButtonTooltip sideOffset={8} label={t('contextTooltips.git.uploadPatchset')} className="shrink-0">
            <Button size="sm" className="shrink-0" onClick={() => void uploadPatchset(liveChangeRequest)} disabled={isCreating}>
              {isCreating ? <Icon name="loader-4" className="size-4 animate-spin" /> : <Icon name="upload-2" className="size-4" />}
              {nextPatchset !== null ? t('gitView.change.push.uploadPatchset', { number: nextPatchset }) : t('gitView.change.push.uploadNew')}
            </Button>
          </ButtonTooltip>
          {branchPush.dialogs}
        </div>
        <div className="min-h-0 flex-1">{preview}</div>
      </div>
    );
  }

  const originRepoUrl = statusProject?.url || null;
  const repoUrl = (useDetectedUpstream && detectedUpstream?.url) ? detectedUpstream.url : originRepoUrl;
  const hostUnreadable = Boolean(!readContext && repositoryHost && binding.status === 'ready' && hostAuthChecked);
  const shouldShowConnectionNotice = Boolean(statusIdentity && sourceControlAuthChecked && status?.connected === false) || hostUnreadable;
  const noticeIdentity = statusIdentity ?? repositoryHost;
  const providerName = noticeIdentity ? descriptorOf(noticeIdentity.provider).label : null;
  const prVisualState = getPrVisualState(status);
  const prColorVar = prVisualState ? `var(--pr-${prVisualState})` : 'var(--status-info)';
  const prStateIconName: IconName = prVisualState === 'draft'
    ? 'git-pr-draft'
    : prVisualState === 'merged'
      ? 'git-merge'
      : prVisualState === 'closed'
        ? 'git-close-pull-request'
        : 'git-pull-request';
  const openOnProviderLabel = providerName
    ? t('gitView.pr.actions.openOnProviderAria', { provider: providerName })
    : t('gitView.header.openPullRequest');
  const prStatusText = pr
    ? [
      t(pr.state === 'merged'
        ? 'sessions.sidebar.group.pr.status.merged'
        : pr.state === 'closed'
          ? 'sessions.sidebar.group.pr.status.closed'
          : pr.draft
            ? 'sessions.sidebar.group.pr.status.draft'
            : 'sessions.sidebar.group.pr.status.open'),
      pr.state === 'open' && pr.mergeable === false ? t('gitView.pr.notMergeable') : null,
      pr.state === 'open' && pr.mergeableState && pr.mergeableState !== 'unknown'
        ? pr.mergeableState
        : null,
    ].filter(Boolean).join(' · ')
    : '';
  const checksText = checks
    ? checks.total > 0
      ? `${checks.success}/${checks.total} ${t('gitView.pr.checks.label')}`
      : `${checks.state} ${t('gitView.pr.checks.label')}`
    : '';
  const headerClassName = 'px-0 py-3 border-b border-edge-muted flex flex-col gap-1';
  const bodyClassName = 'flex flex-col gap-3 py-3';

  const refreshButton = (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          disabled={isLoading || isManualRefreshing}
          onClick={() => void refreshManually()}
          aria-label={t('gitView.pr.actions.refreshAria')}
        >
          <Icon name={isLoading || isManualRefreshing ? 'loader-4' : 'refresh'} className={cn('size-4 text-muted-foreground', (isLoading || isManualRefreshing) && 'animate-spin')} />
        </Button>
      </TooltipTrigger>
      <TooltipContent><p>{t('gitView.pr.actions.refresh')}</p></TooltipContent>
    </Tooltip>
  );

  return (
    <section className={containerClassName}>
      {pr ? <div className={headerClassName}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <ButtonTooltip
              sideOffset={8}
              label={openOnProviderLabel}
              className="shrink-0"
            >
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="shrink-0"
                onClick={() => void openExternalUrl(pr.url)}
                aria-label={openOnProviderLabel}
              >
                <Icon name={prStateIconName} className="size-4 shrink-0" style={{ color: prColorVar }} />
                {providerName
                  ? t('gitView.pr.actions.openOnProvider', { provider: providerName })
                  : t('gitView.header.openPullRequest')}
              </Button>
            </ButtonTooltip>
            <h3 className="typography-ui-header font-semibold text-foreground truncate">{t('gitView.pullRequest.title')}</h3>
            <span className="typography-meta text-muted-foreground truncate">{formatChangeRequestReference(descriptorOf(statusIdentity?.provider), pr.number)}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">{refreshButton}</div>
        </div>

        <div className="@container/pr-actions flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 typography-micro text-muted-foreground">
            <span style={{ color: prColorVar }}>{prStatusText}</span>
            {checks ? (
              <span className="inline-flex items-center gap-1.5">
                <span className={`h-2 w-2 rounded-full ${statusColor(checks.state)}`} />
                {checksText}
              </span>
            ) : null}
            {trackingBranch && selectedRemoteName && trackingBranch.split('/')[0] !== selectedRemoteName ? (
              <span className="min-w-0 truncate">
                {trackingBranch.split('/')[0]} → {selectedRemoteName}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {showWalkthroughAction && readContext && descriptorRegistered(readContext.provider) ? (
              <ButtonTooltip sideOffset={8} label={t('contextTooltips.git.walkthrough')} className="shrink-0">
                <Button
                  variant="outline"
                  size="sm"
                  className="pr-actions__walkthrough-button shrink-0"
                  onClick={() => {
                    const source: PullRequestSource = { kind: 'pr', number: pr.number };
                    if (statusProject) source.sourceRepo = { owner: statusProject.owner, repo: statusProject.name };
                    requestWalkthroughTarget(directory, { source, context: readContext });
                    openContextPanelTab(directory, { mode: 'walkthrough', targetDirectory: null });
                  }}
                  aria-label={t('walkthrough.action.open')}
                >
                  <Icon name="route" className="size-4" />
                  <span className="pr-actions__walkthrough-label typography-ui-label">
                    {t('walkthrough.action.open')}
                  </span>
                </Button>
              </ButtonTooltip>
            ) : null}
          </div>
        </div>
      </div> : null}

      <div className={bodyClassName}>
        {capabilitiesUnavailable ? (
          <div className="space-y-2 rounded-md bg-[var(--status-error-background)] p-3">
            <div className="typography-ui-label text-[var(--status-error-text)]">{t('gitView.pr.capabilitiesUnavailable')}</div>
            <Button variant="outline" size="sm" onClick={retryCapabilities}>
              {t('settings.sourceControl.transport.retry')}
            </Button>
          </div>
        ) : null}
        {shouldShowConnectionNotice && providerName ? (
          <div className="space-y-2">
            <div className="typography-meta text-muted-foreground">
              {t('gitView.pr.providerNotConnected', { provider: providerName })}
            </div>
            <Button variant="outline" size="sm" onClick={openSourceControlSettings} className="w-fit">
              {t('gitView.pr.actions.openSettings')}
            </Button>
          </div>
        ) : null}

        {error ? (
          <div className="space-y-2">
            <div className="typography-ui-label text-foreground">{t('gitView.pr.statusUnavailable')}</div>
            <div dir="auto" className="typography-meta text-muted-foreground break-words">{error}</div>
            {binding.error ? <Button variant="outline" size="sm" onClick={() => void binding.retry()} disabled={binding.status === 'loading'}>
              {t('settings.sourceControl.transport.retry')}
            </Button> : null}
            {repoUrl ? (
              <Button variant="outline" size="sm" asChild className="w-fit">
                <a href={repoUrl} target="_blank" rel="noopener noreferrer">
                  <Icon name="external-link" className="size-4" />
                  {t('gitView.pr.actions.repo')}
                </a>
              </Button>
            ) : null}
          </div>
        ) : null}

        {(livePr || (!pr && !isInitialStatusResolved)) && !error && !shouldShowConnectionNotice && (binding.status === 'loading' || readContext) ? (
          <div className="flex items-center gap-2 typography-micro text-muted-foreground">
            <Icon name="loader-4" className="animate-spin size-4" />
            {t('gitView.pr.checkingStatus')}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {pr && isHistoricalPr ? (
              <div className="flex min-w-0 items-center gap-2 rounded-md oc-tile-inset px-2.5 py-2">
                <Icon
                  name={pr.state === 'merged' ? 'git-merge' : 'git-close-pull-request'}
                  className="size-4 shrink-0"
                  style={{ color: prColorVar }}
                />
                <div className="min-w-0 flex-1 typography-micro text-muted-foreground">
                  {pr.state === 'merged'
                    ? t('gitView.pr.history.merged', { number: pr.number, base: pr.base || targetBaseBranch })
                    : t('gitView.pr.history.closed', { number: pr.number })}
                </div>
                <ButtonTooltip sideOffset={8} label={openOnProviderLabel} className="shrink-0">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="shrink-0"
                    onClick={() => void openExternalUrl(pr.url)}
                    aria-label={openOnProviderLabel}
                  >
                    <Icon name="external-link" className="size-3.5" />
                  </Button>
                </ButtonTooltip>
              </div>
            ) : null}
            <PullRequestCreateForm
              branch={branch}
              trackingBranch={trackingBranch}
              ahead={ahead}
              request={request}
              form={form}
              actions={actions}
              repoUrl={repoUrl}
              refreshButton={refreshButton}
              hasTouchInput={hasTouchInput}
            />
          </div>
        )}
      </div>

    </section>
  );
};
