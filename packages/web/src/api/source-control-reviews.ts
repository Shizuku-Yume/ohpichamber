import type {
  ChangeRequestCommit,
  ChangeRequestLocalRevision,
  ChangeRequestReviewComment,
  ChangeRequestRevision,
  ChangeRequestSubmitRequirement,
  ChangeRequestVerdict,
  ChangeRequestVote,
  ChangeRequestVoteLabel,
  PullRequestStack,
  ChangeRequestStatus,
  CI,
  CISummary,
  SourceControlIdentity,
} from '@ohpichamber/ui/lib/api/types';
import { isHttpUrl } from './source-reference-link';
import {
  isBooleanValue,
  isNonEmptyString,
  isNumberValue,
  isPositiveSafeInteger,
  isStringValue,
  type BoundaryScalar,
} from './boundary-guards';
import {
  isValidId,
  hasMatchingIdentity,
  parseSourceUser,
  parseSourceProject,
  parseSourceChangeRequest,
  parseSourceComment,
} from './source-control-records';

const validateCISummary = (summary: CISummary | CI['summary']): void => {
  if (!['success', 'failure', 'pending', 'unknown'].includes(summary.state)
    || !Number.isInteger(summary.total) || summary.total < 0
    || !Number.isInteger(summary.success) || summary.success < 0
    || !Number.isInteger(summary.failure) || summary.failure < 0
    || !Number.isInteger(summary.pending) || summary.pending < 0
    || (summary.inProgress !== undefined && (!Number.isInteger(summary.inProgress) || summary.inProgress < 0))
    || (summary.queued !== undefined && (!Number.isInteger(summary.queued) || summary.queued < 0))
    || (summary.startedAt !== undefined && !isNonEmptyString(summary.startedAt))) {
    throw new Error('Source control response contained an invalid CI summary');
  }
};

export const parseSourceCI = (ci: CI | null | undefined, identity: SourceControlIdentity): CI | null => {
  if (ci === null || ci === undefined) return null;
  if (!ci.summary) throw new Error('Source control response contained an invalid CI summary');
  validateCISummary(ci.summary);
  if (ci.runs !== undefined) {
    if (!Array.isArray(ci.runs) || ci.runs.some((run) => !run || !isValidId(run.id)
      || !isNonEmptyString(run.name) || !hasMatchingIdentity(run, identity)
      || (run.detailsUrl !== undefined && !isHttpUrl(run.detailsUrl)))) {
      throw new Error('Source control response contained invalid CI runs');
    }
    for (const run of ci.runs) {
      if ((run.startedAt !== undefined && !isNonEmptyString(run.startedAt))
        || (run.completedAt !== undefined && !isNonEmptyString(run.completedAt))
        || (run.status !== undefined && !isNonEmptyString(run.status))
        || (run.conclusion !== undefined && run.conclusion !== null && !isStringValue(run.conclusion))) {
        throw new Error('Source control response contained invalid CI run fields');
      }
      if (run.application !== undefined && (Object.prototype.toString.call(run.application) !== '[object Object]'
        || (run.application.name !== undefined && !isStringValue(run.application.name))
        || (run.application.slug !== undefined && !isStringValue(run.application.slug)))) {
        throw new Error('Source control response contained an invalid CI application');
      }
      if (run.job !== undefined && (Object.prototype.toString.call(run.job) !== '[object Object]'
        || (run.job.runId !== undefined && !isValidId(run.job.runId))
        || (run.job.jobId !== undefined && !isValidId(run.job.jobId))
        || (run.job.url !== undefined && !isHttpUrl(run.job.url))
        || (run.job.name !== undefined && !isStringValue(run.job.name))
        || (run.job.workflowName !== undefined && !isStringValue(run.job.workflowName))
        || (run.job.conclusion !== undefined && run.job.conclusion !== null && !isStringValue(run.job.conclusion)))) {
        throw new Error('Source control response contained an invalid CI job');
      }
      if (run.job?.steps !== undefined && (!Array.isArray(run.job.steps) || run.job.steps.some((step) => !step
        || !isNonEmptyString(step.name)
        || (step.status !== undefined && !isStringValue(step.status))
        || (step.conclusion !== undefined && step.conclusion !== null && !isStringValue(step.conclusion))
        || (step.number !== undefined && (!Number.isInteger(step.number) || step.number < 0))
        || (step.startedAt !== undefined && !isNonEmptyString(step.startedAt))
        || (step.completedAt !== undefined && !isNonEmptyString(step.completedAt))))) {
        throw new Error('Source control response contained invalid CI steps');
      }
      if (run.output !== undefined && (Object.prototype.toString.call(run.output) !== '[object Object]'
        || (run.output.title !== undefined && !isStringValue(run.output.title))
        || (run.output.summary !== undefined && !isStringValue(run.output.summary))
        || (run.output.text !== undefined && !isStringValue(run.output.text)))) {
        throw new Error('Source control response contained invalid CI output');
      }
      if (run.annotations !== undefined && (!Array.isArray(run.annotations) || run.annotations.some((annotation) => !annotation
        || !isNonEmptyString(annotation.message)
        || (annotation.path !== undefined && !isStringValue(annotation.path))
        || (annotation.startLine !== undefined && (!Number.isInteger(annotation.startLine) || annotation.startLine < 0))
        || (annotation.endLine !== undefined && (!Number.isInteger(annotation.endLine) || annotation.endLine < 0))
        || (annotation.level !== undefined && !isStringValue(annotation.level))
        || (annotation.title !== undefined && !isStringValue(annotation.title))
        || (annotation.rawDetails !== undefined && !isStringValue(annotation.rawDetails))))) {
        throw new Error('Source control response contained invalid CI annotations');
      }
    }
  }
  return {
    summary: {
      state: ci.summary.state,
      total: ci.summary.total,
      success: ci.summary.success,
      failure: ci.summary.failure,
      pending: ci.summary.pending,
      inProgress: ci.summary.inProgress,
      queued: ci.summary.queued,
      startedAt: ci.summary.startedAt,
    },
    runs: ci.runs?.map((run) => ({
      ...identity,
      id: String(run.id),
      name: run.name,
      status: run.status,
      conclusion: run.conclusion,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      detailsUrl: run.detailsUrl,
      application: run.application,
      job: run.job,
      output: run.output,
      annotations: run.annotations,
    })),
  };
};

export const parseSourceCommit = (commit: ChangeRequestCommit): ChangeRequestCommit => {
  if (!commit || !isNonEmptyString(commit.sha) || !isStringValue(commit.headline)
    || (commit.authorName !== null && !isStringValue(commit.authorName))
    || (commit.committedAt !== null && !isNonEmptyString(commit.committedAt))
    || (commit.url !== null && !isHttpUrl(commit.url))) {
    throw new Error('Source control response contained an invalid commit');
  }
  return { sha: commit.sha, headline: commit.headline, authorName: commit.authorName, committedAt: commit.committedAt, url: commit.url };
};

const STACK_LAYER_STATES = ['open', 'closed', 'merged'] as const;

const parseSourceStack = (stack: PullRequestStack): PullRequestStack => {
  if (!stack || !isNonEmptyString(stack.base) || !Array.isArray(stack.layers)
    || (stack.number !== null && !Number.isSafeInteger(stack.number))) {
    throw new Error('Source control response contained an invalid merge request chain');
  }
  return {
    number: stack.number,
    base: stack.base,
    layers: stack.layers.map((layer) => {
      const state = STACK_LAYER_STATES.find((candidate) => candidate === layer?.state);
      if (!layer || !Number.isSafeInteger(layer.number) || !isStringValue(layer.title) || !isHttpUrl(layer.url)
        || !state || !isBooleanValue(layer.draft) || !isNonEmptyString(layer.head)) {
        throw new Error('Source control response contained an invalid merge request chain');
      }
      return { number: layer.number, title: layer.title, url: layer.url, state, draft: layer.draft, head: layer.head };
    }),
  };
};

export const parseOptionalStack = (stack: PullRequestStack): PullRequestStack | undefined => {
  try {
    return parseSourceStack(stack);
  } catch {
    return undefined;
  }
};

export const parseSourceVerdict = (verdict: ChangeRequestVerdict, identity: SourceControlIdentity): ChangeRequestVerdict => {
  if (!verdict || (verdict.state !== 'approved' && verdict.state !== 'changes_requested') || !isNonEmptyString(verdict.url)
    || (verdict.createdAt !== null && !isNonEmptyString(verdict.createdAt))) {
    throw new Error('Source control response contained an invalid review verdict');
  }
  const result: ChangeRequestVerdict = { state: verdict.state, url: verdict.url, createdAt: verdict.createdAt };
  if (verdict.author) result.author = parseSourceUser(verdict.author, identity);
  return result;
};

const VOTE_STATUSES = ['approved', 'rejected', 'recommended', 'disliked', 'neutral'] as const;
const REQUIREMENT_STATUSES = ['satisfied', 'unsatisfied', 'overridden', 'not-applicable', 'error', 'forced'] as const;
const REVISION_KINDS = ['rework', 'trivial-rebase', 'merge-first-parent-update', 'no-code-change', 'no-change'] as const;
export const isVoteValue = (value: BoundaryScalar): value is number => isNumberValue(value) && Number.isInteger(value) && value >= -10 && value <= 10;

const parseSourceVote = (vote: ChangeRequestVote, identity: SourceControlIdentity): ChangeRequestVote => {
  if (!vote || !isVoteValue(vote.value) || (vote.revision !== undefined && !isPositiveSafeInteger(vote.revision))) {
    throw new Error('Source control response contained an invalid vote');
  }
  const result: ChangeRequestVote = { user: parseSourceUser(vote.user, identity), value: vote.value };
  if (vote.revision !== undefined) result.revision = vote.revision;
  return result;
};

export const parseSourceVoteLabel = (label: ChangeRequestVoteLabel, identity: SourceControlIdentity): ChangeRequestVoteLabel => {
  const status = VOTE_STATUSES.find((candidate) => candidate === label?.status);
  if (!label || !isNonEmptyString(label.name) || !status || !isVoteValue(label.defaultValue) || !isBooleanValue(label.blocking)
    || !Array.isArray(label.values) || label.values.some((entry) => !entry || !isVoteValue(entry.value) || !isStringValue(entry.description))
    || !Array.isArray(label.permitted) || label.permitted.some((value) => !isVoteValue(value))
    || !Array.isArray(label.votes)) {
    throw new Error('Source control response contained an invalid vote label');
  }
  return {
    name: label.name,
    values: label.values.map((entry) => ({ value: entry.value, description: entry.description })),
    defaultValue: label.defaultValue,
    permitted: [...label.permitted],
    blocking: label.blocking,
    status,
    votes: label.votes.map((vote) => parseSourceVote(vote, identity)),
  };
};

export const parseSourceSubmitRequirement = (requirement: ChangeRequestSubmitRequirement): ChangeRequestSubmitRequirement => {
  const status = REQUIREMENT_STATUSES.find((candidate) => candidate === requirement?.status);
  if (!requirement || !isNonEmptyString(requirement.name) || !status
    || (requirement.description !== undefined && !isStringValue(requirement.description))) {
    throw new Error('Source control response contained an invalid submit requirement');
  }
  const result: ChangeRequestSubmitRequirement = { name: requirement.name, status };
  if (requirement.description) result.description = requirement.description;
  return result;
};

export const parseSourceRevision = (revision: ChangeRequestRevision, identity: SourceControlIdentity): ChangeRequestRevision => {
  const kind = revision?.kind === undefined ? undefined : REVISION_KINDS.find((candidate) => candidate === revision.kind);
  if (!revision || !isPositiveSafeInteger(revision.number) || !isNonEmptyString(revision.sha) || !isNonEmptyString(revision.ref)
    || (revision.createdAt !== null && !isNonEmptyString(revision.createdAt)) || (revision.kind !== undefined && !kind)) {
    throw new Error('Source control response contained an invalid revision');
  }
  const result: ChangeRequestRevision = { number: revision.number, sha: revision.sha, createdAt: revision.createdAt, ref: revision.ref };
  if (revision.uploader) result.uploader = parseSourceUser(revision.uploader, identity);
  if (kind) result.kind = kind;
  return result;
};

const parseSourceLocalRevision = (local: ChangeRequestLocalRevision): ChangeRequestLocalRevision => {
  if (!local || !isNonEmptyString(local.sha)
    || (local.changeId !== null && !isNonEmptyString(local.changeId))
    || (local.uploadedAs !== null && !isPositiveSafeInteger(local.uploadedAs))) {
    throw new Error('Source control response contained an invalid local revision');
  }
  return { sha: local.sha, changeId: local.changeId, uploadedAs: local.uploadedAs };
};

export const parseSourceReviewComment = (comment: ChangeRequestReviewComment, identity: SourceControlIdentity): ChangeRequestReviewComment => {
  if (comment?.revision !== undefined && !isPositiveSafeInteger(comment.revision)) {
    throw new Error('Source control response contained an invalid review comment');
  }
  const result: ChangeRequestReviewComment = { ...parseSourceComment(comment, identity), path: comment.path, line: comment.line, position: comment.position };
  if (comment.revision !== undefined) result.revision = comment.revision;
  return result;
};

export const parseSourceChangeRequestStatus = (
  payload: ChangeRequestStatus,
  identity: SourceControlIdentity,
  requestedBranch: string,
): ChangeRequestStatus => {
  if (!payload || !hasMatchingIdentity(payload.identity, identity)
    || !isNonEmptyString(payload.branch) || payload.branch !== requestedBranch
    || payload.project === undefined || payload.changeRequest === undefined
    || (payload.fetchedAt !== undefined && (!Number.isFinite(payload.fetchedAt) || payload.fetchedAt < 0))
    || (payload.canMerge !== undefined && !isBooleanValue(payload.canMerge))
    || (payload.defaultBranch !== undefined && payload.defaultBranch !== null && !isNonEmptyString(payload.defaultBranch))
    || (payload.resolvedRemoteName !== undefined && payload.resolvedRemoteName !== null && !isNonEmptyString(payload.resolvedRemoteName))) {
    throw new Error('Source control response contained an invalid change request status');
  }
  const result: ChangeRequestStatus = {
    identity,
    project: payload.project === null ? null : parseSourceProject(payload.project, identity),
    branch: payload.branch,
    changeRequest: payload.changeRequest === null ? null : parseSourceChangeRequest(payload.changeRequest, identity),
  };
  if (payload.ci !== undefined) result.ci = parseSourceCI(payload.ci, identity);
  if (payload.canMerge !== undefined) result.canMerge = payload.canMerge;
  if (payload.defaultBranch !== undefined) result.defaultBranch = payload.defaultBranch;
  if (payload.resolvedRemoteName !== undefined) result.resolvedRemoteName = payload.resolvedRemoteName;
  if (payload.fetchedAt !== undefined) result.fetchedAt = payload.fetchedAt;
  if (payload.localRevision !== undefined) result.localRevision = parseSourceLocalRevision(payload.localRevision);
  if (payload.stack === null) result.stack = null;
  else if (payload.stack !== undefined) {
    const stack = parseOptionalStack(payload.stack);
    if (stack) result.stack = stack;
  }
  return result;
};
