import React from 'react';
import { toast } from '@/components/ui';
import { generatePullRequestDescription, getGitLog } from '@/lib/gitApi';
import { getFreshestSourceControlStatusForBranch, useGitHubPrStatusStore } from '@/stores/useGitHubPrStatusStore';
import type { PullRequestSectionProps } from './PullRequestSection';
import type { PullRequestStatus } from './usePullRequestStatus';

const CREATE_AS_DRAFT_KEY = 'ohpichamber:pr-create-as-draft:v1';

const readCreateAsDraft = (): boolean => {
  try { return localStorage.getItem(CREATE_AS_DRAFT_KEY) === 'true'; } catch { return false; }
};

const rememberCreateAsDraft = (draft: boolean): void => {
  try { localStorage.setItem(CREATE_AS_DRAFT_KEY, String(draft)); } catch { /* convenience only */ }
};

const branchToTitle = (branch: string): string => {
  return branch
    .replace(/^refs\/heads\//, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
};

const normalizeBranchRef = (value: string): string => {
  let normalized = value.trim();
  if (!normalized) {
    return '';
  }
  if (normalized.startsWith('refs/heads/')) {
    normalized = normalized.slice('refs/heads/'.length);
  }
  if (normalized.startsWith('heads/')) {
    normalized = normalized.slice('heads/'.length);
  }
  if (normalized.startsWith('remotes/')) {
    normalized = normalized.slice('remotes/'.length);
  }
  return normalized;
};

const remoteBranchToName = (value: string, remoteName: string | null): string => {
  const normalized = normalizeBranchRef(value);
  if (!normalized || normalized.includes('->')) {
    return '';
  }

  if (remoteName) {
    const prefix = `${remoteName}/`;
    if (normalized.startsWith(prefix)) {
      return normalized.slice(prefix.length).trim();
    }
    return '';
  }

  const slashIndex = normalized.indexOf('/');
  if (slashIndex > 0) {
    return normalized.slice(slashIndex + 1).trim();
  }
  return normalized;
};

const getPullRequestSnapshotKey = (directory: string, branch: string): string => `${directory}::${branch}`;

type PullRequestDraftSnapshot = {
  title: string;
  body: string;
  draft: boolean;
  additionalContext: string;
  targetBaseBranch?: string;
  targetBaseBranchChosen?: boolean;
};

const pullRequestDraftSnapshots = new Map<string, PullRequestDraftSnapshot>();

export function usePullRequestDraft(
  { directory, branch, baseBranch, remoteBranches = [], onGeneratedDescription }: PullRequestSectionProps,
  { t, readContext, selectedRemoteName, detectedUpstream, upstreamBranches, descriptorOf }: PullRequestStatus,
) {
  const snapshotKey = React.useMemo(() => getPullRequestSnapshotKey(directory, branch), [directory, branch]);
  const initialSnapshot = React.useMemo(
    () => pullRequestDraftSnapshots.get(snapshotKey) ?? null,
    [snapshotKey]
  );

  const [title, setTitle] = React.useState(() => initialSnapshot?.title ?? branchToTitle(branch));
  const [body, setBody] = React.useState(() => initialSnapshot?.body ?? '');
  const [draft, setDraft] = React.useState(() => initialSnapshot?.draft ?? readCreateAsDraft());
  const [additionalContext, setAdditionalContext] = React.useState(() => initialSnapshot?.additionalContext ?? '');
  const [targetBaseBranchChosen, setTargetBaseBranchChosen] = React.useState(() => initialSnapshot?.targetBaseBranchChosen === true);
  const [targetBaseBranch, setTargetBaseBranch] = React.useState(() => {
    const fromSnapshot = initialSnapshot?.targetBaseBranch
      ? normalizeBranchRef(initialSnapshot.targetBaseBranch)
      : '';
    if (fromSnapshot) {
      return fromSnapshot;
    }
    return normalizeBranchRef(baseBranch);
  });

  const chooseTargetBaseBranch = React.useCallback((value: string) => {
    setTargetBaseBranchChosen(true);
    setTargetBaseBranch(value);
  }, []);

  const [isGenerating, setIsGenerating] = React.useState(false);
  const [topic, setTopic] = React.useState('');
  const [hashtags, setHashtags] = React.useState('');
  const [privateChange, setPrivateChange] = React.useState(false);
  const [isContextOpen, setIsContextOpen] = React.useState(false);
  const [useDetectedUpstream, setUseDetectedUpstream] = React.useState(false);

  const parentChangeRequest = useGitHubPrStatusStore((state) => {
    if (!readContext || !targetBaseBranch) return null;
    const parentStatus = getFreshestSourceControlStatusForBranch(state.entries, readContext, targetBaseBranch);
    if (!parentStatus || parentStatus.defaultBranch === targetBaseBranch) return null;
    const parent = parentStatus.changeRequest ?? parentStatus.pr ?? null;
    return parent?.state === 'open' ? parent : null;
  });

  React.useEffect(() => {
    setUseDetectedUpstream(false);
  }, [directory]);

  const availableBaseBranches = React.useMemo(() => {
    const baseRemoteName = useDetectedUpstream ? null : selectedRemoteName;
    const unique = new Set<string>();

    for (const remoteBranch of remoteBranches) {
      const branchName = remoteBranchToName(remoteBranch, baseRemoteName);
      if (!branchName || branchName === 'HEAD') {
        continue;
      }
      unique.add(branchName);
    }

    if (useDetectedUpstream) {
      for (const b of upstreamBranches) {
        if (b && b !== 'HEAD') {
          unique.add(b);
        }
      }
    }

    const defaultBase = normalizeBranchRef(baseBranch);
    if (defaultBase && defaultBase !== 'HEAD') {
      unique.add(defaultBase);
    }

    const currentTarget = normalizeBranchRef(targetBaseBranch);
    if (currentTarget && currentTarget !== 'HEAD') {
      unique.add(currentTarget);
    }

    return Array.from(unique).sort((a, b) => a.localeCompare(b));
  }, [baseBranch, remoteBranches, selectedRemoteName, targetBaseBranch, upstreamBranches, useDetectedUpstream]);

  React.useEffect(() => {
    const normalizedBase = normalizeBranchRef(baseBranch);
    if (!targetBaseBranch && normalizedBase) {
      setTargetBaseBranch(normalizedBase);
      return;
    }

    if (availableBaseBranches.length === 0) {
      return;
    }

    if (!availableBaseBranches.includes(targetBaseBranch)) {
      const fallback = availableBaseBranches.includes(normalizedBase)
        ? normalizedBase
        : availableBaseBranches[0];
      if (fallback) {
        setTargetBaseBranch(fallback);
      }
    }
  }, [availableBaseBranches, baseBranch, targetBaseBranch]);

  React.useEffect(() => {
    if (detectedUpstream) {
      setUseDetectedUpstream(true);
    }
  }, [detectedUpstream]);

  React.useEffect(() => {
    if (useDetectedUpstream && detectedUpstream?.defaultBranch) {
      setTargetBaseBranch(detectedUpstream.defaultBranch);
    }
  }, [useDetectedUpstream, detectedUpstream?.defaultBranch]);

  React.useEffect(() => {
    const snapshot = pullRequestDraftSnapshots.get(snapshotKey) ?? null;
    setTitle(snapshot?.title ?? branchToTitle(branch));
    setBody(snapshot?.body ?? '');
    setDraft(snapshot?.draft ?? readCreateAsDraft());
    const chosen = snapshot?.targetBaseBranchChosen === true && Boolean(snapshot.targetBaseBranch);
    setTargetBaseBranchChosen(chosen);
    setTargetBaseBranch(chosen && snapshot?.targetBaseBranch ? normalizeBranchRef(snapshot.targetBaseBranch) : normalizeBranchRef(baseBranch));
  }, [baseBranch, branch, snapshotKey]);

  React.useEffect(() => {
    if (!directory || !branch) {
      return;
    }
    pullRequestDraftSnapshots.set(snapshotKey, {
      title,
      body,
      draft,
      additionalContext,
      targetBaseBranch,
      targetBaseBranchChosen,
    });
  }, [snapshotKey, title, body, draft, additionalContext, targetBaseBranch, targetBaseBranchChosen, directory, branch]);

  const commitRangeBase = (useDetectedUpstream && detectedUpstream?.defaultBranchSha)
    ? detectedUpstream.defaultBranchSha
    : readContext
      ? `${readContext.primaryRemote}/${targetBaseBranch}`
      : targetBaseBranch;

  React.useEffect(() => {
    if (!directory || !branch || !commitRangeBase) return;
    let cancelled = false;
    void getGitLog(directory, { from: commitRangeBase, to: branch, maxCount: 2 })
      .then((log) => {
        const subject = log.all.length === 1 ? log.all[0]?.message.trim() : '';
        if (cancelled || !subject) return;
        setTitle((current) => (current === branchToTitle(branch) ? subject : current));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [branch, commitRangeBase, directory]);

  const chooseDraft = (next: boolean) => {
    setDraft(next);
    rememberCreateAsDraft(next);
  };

  const generateDescription = React.useCallback(async () => {
    if (isGenerating) return;
    if (!directory) return;
    setIsGenerating(true);
    try {
      const baseRef = commitRangeBase;
      const payload: Parameters<typeof generatePullRequestDescription>[1] = {
        base: baseRef,
        head: branch,
      };
      if (readContext?.provider) payload.changeRequestProvider = descriptorOf(readContext.provider);
      if (additionalContext) {
        payload.context = additionalContext;
      }
      const generated = await generatePullRequestDescription(directory, payload);

      if (generated.title?.trim()) {
        setTitle(generated.title.trim());
      }
      if (generated.body?.trim()) {
        setBody(generated.body.trim());
      }
      onGeneratedDescription?.();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      toast.error(t('gitView.pr.toast.generateDescriptionFailed'), { description: message });
    } finally {
      setIsGenerating(false);
    }
  }, [additionalContext, branch, commitRangeBase, descriptorOf, directory, isGenerating, onGeneratedDescription, readContext, t]);

  return {
    title, setTitle, body, setBody, draft, chooseDraft, additionalContext, setAdditionalContext, isContextOpen,
    setIsContextOpen, topic, setTopic, hashtags, setHashtags, privateChange, setPrivateChange, parentChangeRequest,
    targetBaseBranch, chooseTargetBaseBranch, availableBaseBranches, useDetectedUpstream, commitRangeBase,
    isGenerating, generateDescription,
  };
}

export type PullRequestDraft = ReturnType<typeof usePullRequestDraft>;
