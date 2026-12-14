import type { ChangeRequestLiveSummary, CI, CISummary } from '@/lib/api/types';
import { getSourceControlBaseUrl } from '@/lib/source-control/identity';
import { prVisualStateOf } from '@/lib/source-control/prVisualState';
import type { TrackedThread } from '@/lib/trackedItems/model';
import { getIdentityFromEntry, getStatusChangeRequest, type PrStatusEntry, type SourceControlStatus } from './gitHubPrStatusEntries';

const getStatusChecks = (status: SourceControlStatus | null | undefined): CISummary | null => status?.ci?.summary ?? status?.checks ?? null;

export const getBranchTrackedPull = (entry: PrStatusEntry | undefined): TrackedThread<'pull'> | null => {
  const identity = getIdentityFromEntry(entry);
  const pr = getStatusChangeRequest(entry?.status);
  const project = entry?.status?.project;
  const owner = project?.owner ?? entry?.status?.repo?.owner;
  const repo = project?.name ?? entry?.status?.repo?.repo;
  const { provider, instance, accountId } = identity ?? {};
  if (!entry || !provider || !instance || !accountId || !pr || pr.state !== 'open' || !owner || !repo) return null;
  return { provider, instance, kind: 'pull', owner, repo, number: pr.number, accountId };
};

const sameChecks = (left: CISummary | null | undefined, right: CISummary | null | undefined): boolean => (
  (left ?? null) === (right ?? null)
  || Boolean(left && right
    && left.state === right.state
    && left.total === right.total
    && left.success === right.success
    && left.failure === right.failure
    && left.pending === right.pending)
);

export const applyLiveSummary = (
  status: SourceControlStatus,
  summary: ChangeRequestLiveSummary,
  fetchedAt: number,
): SourceControlStatus | null => {
  const pr = getStatusChangeRequest(status);
  if (!pr || pr.number !== summary.number) {
    return null;
  }
  const isOpen = summary.state === 'open';
  const unchanged = pr.state === summary.state
    && pr.draft === summary.draft
    && pr.title === summary.title
    && (pr.mergeable ?? null) === summary.mergeable
    && (pr.mergeableState ?? null) === summary.mergeableState
    && (pr.isInMergeQueue ?? false) === (summary.isInMergeQueue ?? false)
    && JSON.stringify(pr.mergeQueueEntry ?? null) === JSON.stringify(summary.mergeQueueEntry ?? null)
    && JSON.stringify(pr.autoMergeRequest ?? null) === JSON.stringify(summary.autoMergeRequest ?? null)
    && (!summary.headSha || pr.headSha === summary.headSha)
    && (!summary.base || pr.base === summary.base)
    && sameChecks(getStatusChecks(status), summary.checks);
  if (unchanged) {
    return null;
  }
  const live = {
    state: summary.state,
    draft: summary.draft,
    title: summary.title,
    headSha: summary.headSha ?? pr.headSha,
    base: summary.base ?? pr.base,
    mergeable: summary.mergeable,
    mergeableState: summary.mergeableState,
    isInMergeQueue: summary.isInMergeQueue ?? false,
    mergeQueueEntry: summary.mergeQueueEntry ?? null,
    autoMergeRequest: summary.autoMergeRequest ?? null,
  };
  const ci: CI | null = summary.checks ? { ...status.ci, summary: summary.checks } : null;
  return {
    ...status,
    fetchedAt,
    ...(status.changeRequest ? { changeRequest: { ...status.changeRequest, ...live } } : {}),
    ...(status.pr ? { pr: { ...status.pr, ...live } } : {}),
    ci,
    checks: summary.checks,
    canMerge: isOpen ? status.canMerge : false,
  };
};

export type PrVisualSummary = {
  provider: string | null;
  number: number;
  visualState: string;
  prState: string;
  draft: boolean;
  title: string | null;
  url: string | null;
  base: string | null;
  head: string | null;
  checks: { state: string; total: number; success: number; failure: number; pending: number } | null;
  canMerge: boolean | null;
  mergeableState: string | null;
  repo: { owner: string; repo: string } | null;
};

const derivePrVisualState = (status: SourceControlStatus | null): string | null => {
  const pr = status?.pr;
  if (!pr) return null;
  return prVisualStateOf({
    state: pr.state,
    draft: pr.draft,
    checksState: status?.checks?.state,
    mergeable: pr.mergeable,
    mergeableState: pr.mergeableState,
  });
};

const deriveSummary = (
  status: SourceControlStatus | null,
  fallbackProvider: string | null = null,
): PrVisualSummary | null => {
  const vs = derivePrVisualState(status);
  const pr = getStatusChangeRequest(status);
  const checks = getStatusChecks(status);
  const project = status?.project;
  const legacyRepo = status?.repo;
  if (!vs || !pr?.number) return null;
  return {
    provider: status?.identity?.provider ?? fallbackProvider,
    number: pr.number,
    visualState: vs,
    prState: pr.state,
    draft: Boolean(pr.draft),
    title: typeof pr.title === 'string' && pr.title.trim().length > 0 ? pr.title : null,
    url: typeof pr.url === 'string' && pr.url.trim().length > 0 ? pr.url : null,
    base: typeof pr.base === 'string' && pr.base.trim().length > 0 ? pr.base : null,
    head: typeof pr.head === 'string' && pr.head.trim().length > 0 ? pr.head : null,
    checks: checks
      ? { state: checks.state, total: checks.total, success: checks.success, failure: checks.failure, pending: checks.pending }
      : null,
    canMerge: typeof status?.canMerge === 'boolean' ? status.canMerge : null,
    mergeableState: typeof pr.mergeableState === 'string' ? pr.mergeableState : null,
    repo: project
      ? { owner: project.owner, repo: project.name }
      : legacyRepo ? { owner: legacyRepo.owner, repo: legacyRepo.repo } : null,
  };
};

const summarySignature = (s: PrVisualSummary): string =>
  `${s.provider ?? ''}:${s.number}:${s.visualState}:${s.prState}:${s.draft}:${s.title ?? ''}:${s.url ?? ''}:${s.base ?? ''}:${s.head ?? ''}:${s.canMerge ?? ''}:${s.mergeableState ?? ''}:${s.checks?.state ?? ''}:${s.checks?.total ?? ''}:${s.checks?.success ?? ''}:${s.checks?.failure ?? ''}:${s.checks?.pending ?? ''}:${s.repo?.owner ?? ''}:${s.repo?.repo ?? ''}`;

const PR_SUMMARY_CACHE_MAX_ENTRIES = 300;
const prSummaryCacheByKey = new Map<string, { sig: string; summary: PrVisualSummary }>();

export const getCachedPrSummary = (
  cacheKey: string,
  status: SourceControlStatus | null | undefined,
  fallbackProvider: string | null = null,
): PrVisualSummary | null => {
  const summary = status ? deriveSummary(status, fallbackProvider) : null;
  if (!summary) {
    prSummaryCacheByKey.delete(cacheKey);
    return null;
  }

  const sig = summarySignature(summary);
  const cached = prSummaryCacheByKey.get(cacheKey);
  if (cached?.sig === sig) return cached.summary;

  if (!cached && prSummaryCacheByKey.size >= PR_SUMMARY_CACHE_MAX_ENTRIES) {
    const oldestKey = prSummaryCacheByKey.keys().next().value;
    if (oldestKey !== undefined) prSummaryCacheByKey.delete(oldestKey);
  }
  prSummaryCacheByKey.set(cacheKey, { sig, summary });
  return summary;
};

type LinkedChangeRequest = { owner: string; repo: string; number: number; url: string; title: string };

const linkedPrStatus = (link: LinkedChangeRequest, summary: ChangeRequestLiveSummary): SourceControlStatus => ({
  connected: true,
  repo: { owner: link.owner, repo: link.repo, url: '' },
  pr: {
    number: summary.number,
    title: summary.title || link.title,
    url: link.url,
    state: summary.state,
    draft: summary.draft,
    base: '',
    head: '',
    headSha: summary.headSha,
    mergeable: summary.mergeable,
    mergeableState: summary.mergeableState,
  },
  checks: summary.checks,
});

const canonicalChangeRequestUrl = (link: LinkedChangeRequest, instance: string): string => {
  let segments: string[];
  try {
    segments = new URL(link.url).pathname.toLowerCase().split('/').filter(Boolean);
  } catch {
    return link.url;
  }
  const after = link.owner.split('/').length + 1;
  const end = segments.findIndex((segment, index) => index > after && segment === String(link.number));
  const path = end >= 0 ? segments.slice(0, end + 1) : segments;
  return `${getSourceControlBaseUrl({ instance }).toLowerCase()}/${path.join('/')}`;
};

const linkedSummaries = new WeakMap<ChangeRequestLiveSummary, Map<string, PrVisualSummary>>();

export const getLinkedChangeRequestVisualSummary = (
  cacheKey: string,
  link: LinkedChangeRequest,
  summary: ChangeRequestLiveSummary,
  identity: { provider: string; instance: string },
): PrVisualSummary | null => {
  const folded = { ...link, owner: link.owner.toLowerCase(), repo: link.repo.toLowerCase() };
  const derived = deriveSummary(
    linkedPrStatus({ ...folded, url: canonicalChangeRequestUrl(folded, identity.instance) }, summary),
    identity.provider,
  );
  if (!derived) return null;
  let variants = linkedSummaries.get(summary);
  if (!variants) {
    variants = new Map();
    linkedSummaries.set(summary, variants);
  }
  const key = JSON.stringify([cacheKey, derived]);
  const existing = variants.get(key);
  if (existing) return existing;
  variants.set(key, derived);
  return derived;
};
