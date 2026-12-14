import type {
  ChangeRequest,
  ChangeRequestContext,
  ChangeRequestStatus,
  Issue,
  IssueComment,
  PageResult,
  ProjectUpstream,
  SourceControlAPI,
  SourceControlIdentity,
  SourceControlReadContext,
  Label,
  RepositoryReferenceReviewer,
  RepositorySelector,
} from '@ohpichamber/ui/lib/api/types';
import { runtimeFetch } from '@ohpichamber/ui/lib/runtime-fetch';
import {
  fetchChangeRequestListStatuses,
  fetchRepositoryReferenceDetail,
  fetchRepositoryReferences,
  fetchRepositoryReferencesAcross,
  parseReviewSummaries,
} from './repository-references';
import { isHttpUrl, parseSourceReferenceLinks } from './source-reference-link';
import { branchWriteFlags, createBranchWrites } from './source-control-branch-writes';
import { parseReviewerStates } from './review-state';
import { isBooleanValue, isNonEmptyString, isNumberValue, isStringValue } from './boundary-guards';
import { createItemWrites, writeFlags } from './source-control-item-writes';
import {
  type SourceControlFetch,
  providerLabel,
  normalizeIdentity,
  request,
  boundReadQuery,
} from './source-control-request';
import { createRepositoryBindings, createProviderAccounts } from './source-control-accounts';
import {
  isValidId,
  hasMatchingIdentity,
  parseSourceUser,
  parseSourceProject,
  parseSourceChangeRequest,
  parseSourceComment,
} from './source-control-records';
import {
  parseSourceCI,
  parseSourceCommit,
  parseOptionalStack,
  parseSourceVerdict,
  parseSourceVoteLabel,
  parseSourceSubmitRequirement,
  parseSourceRevision,
  parseSourceReviewComment,
  parseSourceChangeRequestStatus,
} from './source-control-reviews';
import { createChangeWrites, createLabelWrites, createConversationWrites } from './source-control-writes';

export { normalizeIdentity, post } from './source-control-request';
export {
  mutationBody,
  parseEmptyMutationResult,
  parseMutationReceipt,
  parseStateMutationResult,
  type MutationReceiptDTO,
} from './source-control-receipts';
export { configureWebTransportBinding, removeWebTransportBinding, configureWebAuxiliaryBinding } from './source-control-accounts';

interface WebSourceControlAPIOptions {
  fetch?: SourceControlFetch;
}

interface BranchesDTO {
  branches?: string[];
}

const parseIncompleteProjectIds = (ids: PageResult<never>['incompleteProjectIds']): string[] | undefined => {
  if (ids === undefined) return undefined;
  if (!Array.isArray(ids) || ids.some((id) => !isNonEmptyString(id))) {
    throw new Error('Source control response contained invalid incomplete projects');
  }
  return [...ids];
};

const parsePageFields = (page: number | undefined, hasMore: boolean | undefined): Pick<PageResult<never>, 'page' | 'hasMore'> => {
  if (!isNumberValue(page) || !Number.isInteger(page) || page < 1 || !isBooleanValue(hasMore)) {
    throw new Error('Source control response contained invalid pagination');
  }
  return { page, hasMore };
};

const parsePage = <TItem>(payload: PageResult<TItem>, items: TItem[]): PageResult<TItem> => {
  const result: PageResult<TItem> = { items, ...parsePageFields(payload.page, payload.hasMore) };
  const incompleteProjectIds = parseIncompleteProjectIds(payload.incompleteProjectIds);
  if (incompleteProjectIds?.length) result.incompleteProjectIds = incompleteProjectIds;
  return result;
};
const parseBranches = (payload: BranchesDTO): string[] => {
  if (!payload || !Array.isArray(payload.branches) || payload.branches.some((branch) => !isNonEmptyString(branch))) {
    throw new Error('Source control response contained invalid branches');
  }
  return [...payload.branches];
};

interface RepositoryChoicesDTO {
  connected?: boolean;
  items?: Array<{ name?: string; color?: string; id?: string; login?: string; avatarUrl?: string }>;
}

const readRepositoryChoices = async (
  fetch: SourceControlFetch, context: SourceControlReadContext, project: RepositorySelector,
  path: string, role?: 'assignee' | 'reviewer',
): Promise<NonNullable<RepositoryChoicesDTO['items']>> => {
  const identity = normalizeIdentity(context);
  const query = boundReadQuery(context);
  query.set('owner', project.owner);
  query.set('repo', project.repo);
  if (role) query.set('role', role);
  const payload = await request<RepositoryChoicesDTO>(fetch, identity, path, {}, query);
  if (payload.connected !== true) throw new Error(`${providerLabel(identity)} is not connected`);
  if (!Array.isArray(payload.items)) throw new Error('Source control response contained an invalid list');
  return payload.items;
};

const parseLabelChoices = (items: NonNullable<RepositoryChoicesDTO['items']>): Label[] => items.map((item) => {
  if (!isNonEmptyString(item.name) || (item.color !== undefined && !isStringValue(item.color))) {
    throw new Error('Source control response contained an invalid label');
  }
  return item.color ? { name: item.name, color: item.color } : { name: item.name };
});

const parseReviewerChoices = (items: NonNullable<RepositoryChoicesDTO['items']>): RepositoryReferenceReviewer[] => items.map((item) => {
  if (!isNonEmptyString(item.id) || !isNonEmptyString(item.login) || (item.avatarUrl !== undefined && !isHttpUrl(item.avatarUrl))) {
    throw new Error('Source control response contained an invalid user');
  }
  return item.avatarUrl ? { id: item.id, login: item.login, avatarUrl: item.avatarUrl } : { id: item.id, login: item.login };
});

const parseSourceIssue = (issue: Issue, identity: SourceControlIdentity): Issue => {
  if (!issue || !isValidId(issue.id) || !Number.isInteger(issue.number) || issue.number < 1
    || !isNonEmptyString(issue.title) || !isHttpUrl(issue.url)
    || (issue.state !== 'open' && issue.state !== 'closed') || !hasMatchingIdentity(issue, identity)
    || (issue.body !== undefined && !isStringValue(issue.body))
    || (issue.author !== undefined && issue.author !== null && !hasMatchingIdentity(issue.author, identity))
    || (issue.createdAt !== undefined && !isNonEmptyString(issue.createdAt))
    || (issue.updatedAt !== undefined && !isNonEmptyString(issue.updatedAt))) {
    throw new Error('Source control response contained an invalid issue');
  }
  if (issue.assignees !== undefined && (!Array.isArray(issue.assignees)
    || issue.assignees.some((user) => !hasMatchingIdentity(user, identity)))) {
    throw new Error('Source control response contained invalid issue assignees');
  }
  if (issue.labels !== undefined && (!Array.isArray(issue.labels) || issue.labels.some((label) => !label
    || !isNonEmptyString(label.name) || (label.color !== undefined && !isStringValue(label.color))))) {
    throw new Error('Source control response contained invalid issue labels');
  }
  const result: Issue = {
    ...identity,
    id: String(issue.id),
    number: issue.number,
    project: parseSourceProject(issue.project, identity),
    title: issue.title,
    url: issue.url,
    state: issue.state,
  };
  if (issue.body !== undefined) result.body = issue.body;
  if (issue.author !== undefined) result.author = issue.author ? parseSourceUser(issue.author, identity) : null;
  if (issue.assignees !== undefined) result.assignees = issue.assignees.map((user) => parseSourceUser(user, identity));
  if (issue.labels !== undefined) result.labels = issue.labels.map((label) => ({ name: label.name, color: label.color }));
  Object.assign(result, writeFlags(issue));
  if (issue.createdAt) result.createdAt = issue.createdAt;
  if (issue.updatedAt) result.updatedAt = issue.updatedAt;
  const references = parseSourceReferenceLinks(issue.references);
  if (references.length > 0) result.references = references;
  return result;
};

export const createWebSourceControlAPI = (options: WebSourceControlAPIOptions = {}): SourceControlAPI => {
  const fetch = options.fetch ?? runtimeFetch;

  return {
    ...createBranchWrites(fetch),
    ...createRepositoryBindings(fetch),
    ...createProviderAccounts(fetch),
    changeRequestStatus: async (context, branch, requestOptions): Promise<ChangeRequestStatus> => {
      const normalized = normalizeIdentity(context);
      const query = boundReadQuery(context);
      query.set('branch', branch);
      if (requestOptions?.force) query.set('force', 'true');
      const payload = await request<ChangeRequestStatus>(fetch, normalized, '/pr/status', {}, query);
      return parseSourceChangeRequestStatus(payload, normalized, branch);
    },
    ...createChangeWrites(fetch),
    ...createItemWrites(fetch),
    ...createLabelWrites(fetch),
    refreshProviderReads: async (identity, scope) => {
      const query = 'item' in scope
        ? new URLSearchParams({ scope: 'item', owner: scope.item.owner, repo: scope.item.repo, number: String(scope.item.number) })
        : new URLSearchParams({ scope: 'lists' });
      await request<Record<string, never>>(fetch, identity, '/read-cache/refresh', { method: 'POST' }, query);
    },
    referenceLabels: async (context, project) => parseLabelChoices(await readRepositoryChoices(fetch, context, project, '/references/labels')),
    referenceReviewers: async (context, project, role) => parseReviewerChoices(await readRepositoryChoices(fetch, context, project, '/references/reviewers', role)),
    ...createConversationWrites(fetch),
    changeRequestsList: async (context, listOptions): Promise<PageResult<ChangeRequest>> => {
      const normalized = normalizeIdentity(context);
      const query = boundReadQuery(context);
      query.set('page', String(listOptions?.page ?? 1));
      if (listOptions?.query) query.set('query', listOptions.query);
      if (listOptions?.state) query.set('state', listOptions.state);
      if (listOptions?.people) query.set('people', listOptions.people);
      for (const label of listOptions?.labels ?? []) query.append('label', label);
      const payload = await request<PageResult<ChangeRequest>>(fetch, normalized, '/pulls/list', {}, query);
      if (!payload || !Array.isArray(payload.items)) throw new Error('Source control response contained invalid change requests');
      return parsePage(payload, payload.items.map((item) => parseSourceChangeRequest(item, normalized)));
    },
    changeRequestContext: async (context, number, contextOptions): Promise<ChangeRequestContext> => {
      const normalized = normalizeIdentity(context);
      const query = boundReadQuery(context);
      query.set('number', String(number));
      if (contextOptions?.includeDiff) query.set('diff', '1');
      if (contextOptions?.includeCIDetails) query.set('checkDetails', '1');
      if (contextOptions?.includeTimeline) query.set('timeline', '1');
      if (contextOptions?.includeReferences) query.set('references', '1');
      if (contextOptions?.revision) query.set('revision', contextOptions.revision);
      if (contextOptions?.project) {
        query.set('owner', contextOptions.project.owner);
        query.set('repo', contextOptions.project.name);
      }
      const payload = await request<ChangeRequestContext>(fetch, normalized, '/pulls/context', {}, query);
      const result: ChangeRequestContext = {
        identity: normalized,
        project: payload.project ? parseSourceProject(payload.project, normalized) : null,
        changeRequest: payload.changeRequest ? parseSourceChangeRequest(payload.changeRequest, normalized) : null,
        issueComments: payload.issueComments.map((comment) => parseSourceComment(comment, normalized)),
        reviewComments: payload.reviewComments.map((comment) => parseSourceReviewComment(comment, normalized)),
        files: payload.files.map((file) => ({ ...file })),
        diff: payload.diff,
        ci: parseSourceCI(payload.ci, normalized),
        fetchedAt: payload.fetchedAt,
      };

      if (payload.commits) {
        result.commits = payload.commits.map(parseSourceCommit);
        result.commitsComplete = payload.commitsComplete !== false;
        result.verdicts = (payload.verdicts ?? []).map((verdict) => parseSourceVerdict(verdict, normalized));
        if (payload.reviewers) result.reviewers = payload.reviewers.map((user) => parseSourceUser(user, normalized));
      }
      const references = parseSourceReferenceLinks(payload.references);
      if (references.length > 0) result.references = references;
      if (payload.stack === null) result.stack = null;
      else if (payload.stack !== undefined) {
        const stack = parseOptionalStack(payload.stack);
        if (stack) result.stack = stack;
      }
      const reviewerStates = payload.reviewerStates === undefined ? undefined : parseReviewerStates(payload.reviewerStates, normalized, parseSourceUser);
      if (reviewerStates) result.reviewerStates = reviewerStates;
      if (payload.voteLabels !== undefined) {
        if (!Array.isArray(payload.voteLabels)) throw new Error('Source control response contained invalid vote labels');
        result.voteLabels = payload.voteLabels.map((label) => parseSourceVoteLabel(label, normalized));
      }
      if (payload.submitRequirements !== undefined) {
        if (!Array.isArray(payload.submitRequirements)) throw new Error('Source control response contained invalid submit requirements');
        result.submitRequirements = payload.submitRequirements.map(parseSourceSubmitRequirement);
      }
      if (payload.revisions !== undefined) {
        if (!Array.isArray(payload.revisions)) throw new Error('Source control response contained invalid revisions');
        result.revisions = payload.revisions.map((revision) => parseSourceRevision(revision, normalized));
      }
      Object.assign(result, branchWriteFlags(payload));
      const reviews = parseReviewSummaries(payload.reviews);
      if (reviews) result.reviews = reviews;
      if (payload.canDismissReviews === true || payload.canDismissReviews === false) result.canDismissReviews = payload.canDismissReviews;
      return result;
    },

    issuesList: async (context, listOptions): Promise<PageResult<Issue>> => {
      const normalized = normalizeIdentity(context);
      const query = boundReadQuery(context);
      query.set('page', String(listOptions?.page ?? 1));
      if (listOptions?.query) query.set('query', listOptions.query);
      if (listOptions?.state) query.set('state', listOptions.state);
      if (listOptions?.people) query.set('people', listOptions.people);
      for (const label of listOptions?.labels ?? []) query.append('label', label);
      const payload = await request<PageResult<Issue>>(fetch, normalized, '/issues/list', {}, query);
      if (!payload || !Array.isArray(payload.items)) throw new Error('Source control response contained invalid issues');
      return parsePage(payload, payload.items.map((item) => parseSourceIssue(item, normalized)));
    },
    issueGet: async (context, number, projectSelector, readOptions): Promise<Issue | null> => {
      const normalized = normalizeIdentity(context);
      const query = boundReadQuery(context);
      query.set('number', String(number));
      if (readOptions?.includeReferences) query.set('references', '1');
      if (projectSelector) {
        query.set('owner', projectSelector.owner);
        query.set('repo', projectSelector.name);
      }

      const payload = await request<(Issue) | null>(fetch, normalized, '/issues/get', {}, query);
      return payload === null ? null : parseSourceIssue(payload, normalized);
    },
    issueComments: async (context, number, projectSelector): Promise<IssueComment[]> => {
      const normalized = normalizeIdentity(context);
      const query = boundReadQuery(context);
      query.set('number', String(number));
      if (projectSelector) {
        query.set('owner', projectSelector.owner);
        query.set('repo', projectSelector.name);
      }
      const payload = await request<IssueComment[]>(fetch, normalized, '/issues/comments', {}, query);
      if (!Array.isArray(payload)) throw new Error('Source control response contained invalid comments');
      return payload.map((comment) => parseSourceComment(comment, normalized));
    },
    projectUpstream: async (context): Promise<ProjectUpstream> => {
      const normalized = normalizeIdentity(context);
      const query = boundReadQuery(context);
      const payload = await request<ProjectUpstream>(fetch, normalized, '/repo/upstream', {}, query);
      if (!payload || !hasMatchingIdentity(payload.identity, normalized) || !isBooleanValue(payload.isFork)
        || (payload.upstream !== null && payload.upstream === undefined)
        || payload.isFork !== Boolean(payload.upstream)) {
        throw new Error('Source control response contained an invalid upstream');
      }
      return { identity: normalized, isFork: payload.isFork, upstream: payload.upstream ? parseSourceProject(payload.upstream, normalized) : null };
    },
    projectBranches: async (context, owner, project) => {
      const normalized = normalizeIdentity(context);
      const query = boundReadQuery(context);
      query.set('owner', owner);
      query.set('repo', project);
      const payload = await request<BranchesDTO>(fetch, normalized, '/repo/branches', {}, query);
      return parseBranches(payload);
    },
    references: (context, referenceOptions) => fetchRepositoryReferences(fetch, context, referenceOptions),
    referencesAcross: (contexts, referenceOptions) => fetchRepositoryReferencesAcross(fetch, contexts, referenceOptions),
    referenceDetail: (context, item, readOptions) => fetchRepositoryReferenceDetail(fetch, context, item, readOptions),
    changeRequestListStatuses: (context, refs) => fetchChangeRequestListStatuses(fetch, context, refs),
  };
};
