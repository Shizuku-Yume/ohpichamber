import React from 'react';

import { getGitCommitSummaries } from '@/lib/gitApi';
import { computeIntegratePlan, type IntegratePlan } from '@/lib/git/integrateWorktreeCommits';

type IntegrateUiState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; plan: IntegratePlan }
  | { kind: 'running'; plan: IntegratePlan };

type IntegrateCommitSummary = { sha: string; short: string; subject: string };

export const useIntegratePlanState = ({
  isEligible,
  repoRoot,
  sourceBranch,
  targetBranch,
  refreshKey,
  openConflictCount,
}: {
  isEligible: boolean;
  repoRoot: string;
  sourceBranch: string;
  targetBranch: string;
  refreshKey: number | undefined;
  openConflictCount: number;
}) => {
  const [ui, setUi] = React.useState<IntegrateUiState>({ kind: 'idle' });
  const [showAllCommits, setShowAllCommits] = React.useState(false);
  const [commitSummaries, setCommitSummaries] = React.useState<IntegrateCommitSummary[]>([]);

  React.useEffect(() => {
    if (!isEligible) {
      setUi({ kind: 'idle' });
      return;
    }
    let cancelled = false;
    setUi({ kind: 'loading' });
    void (async () => {
      try {
        const plan = await computeIntegratePlan({ repoRoot, sourceBranch, targetBranch });
        if (cancelled) return;
        setUi({ kind: 'ready', plan });

        if (plan.commits.length > 0) {
          const max = 50;
          const subset = plan.commits.slice(-max).reverse();
          const parsed = await getGitCommitSummaries(repoRoot, subset);
          if (!cancelled) {
            setCommitSummaries(parsed);
            setShowAllCommits(false);
          }
        } else {
          if (!cancelled) {
            setCommitSummaries([]);
            setShowAllCommits(false);
          }
        }
      } catch {
        if (!cancelled) setUi({ kind: 'idle' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isEligible, repoRoot, sourceBranch, targetBranch, refreshKey, openConflictCount]);

  return { ui, setUi, commitSummaries, showAllCommits, setShowAllCommits };
};
