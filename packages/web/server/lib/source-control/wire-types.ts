export type SourceControlJson = null | boolean | number | string | SourceControlJson[] | { [key: string]: SourceControlJson };
export type SourceControlJsonObject = { [key: string]: SourceControlJson };

export type SourceControlProjectRef = { id: string; owner: string; name: string };

export type SourceControlMutationTarget = {
  repositoryId: string;
  bindingRevision: number;
  primaryRemote: string;
  project: SourceControlProjectRef;
  number?: number;
  head?: string;
  base?: string; headSha?: string;
};

export type SourceControlChangeRequestSource = {
  sourceProject: SourceControlProjectRef;
  targetProject: SourceControlProjectRef;
  classification: 'same-repository' | 'contributor-fork';
  headSha: string;
  headRef: string;
  endpoint: string;
};

export const SOURCE_CONTROL_REVIEW_STATES = [
  'approved',
  'changes_requested',
  'commented',
  'pending',
  'dismissed',
] as const;

export type SourceControlReviewState = (typeof SOURCE_CONTROL_REVIEW_STATES)[number];

export type SourceControlReviewSummary = {
  id: string;
  state: SourceControlReviewState;
  author?: { login: string; avatarUrl?: string } | null;
  submittedAt?: string | null;
};
